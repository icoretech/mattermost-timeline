import type { GlobalState } from "@mattermost/types/store";
import { createStore } from "redux";
import { watchChannelEntry } from "./channel_entry";

const sidebar = {
  id: "timeline",
  showRHSPlugin: { type: "SHOW" },
  hideRHSPlugin: { type: "HIDE" },
  toggleRHSPlugin: { type: "TOGGLE" },
};

function setup() {
  const initial = {
    entities: {
      channels: {
        currentChannelId: "a",
        channels: {
          a: { id: "a", team_id: "t", name: "deploys" },
          b: { id: "b", team_id: "t", name: "general" },
        },
      },
      teams: { currentTeamId: "t", teams: { t: { id: "t", name: "team" } } },
      users: { currentUserId: "me" },
    },
    views: { rhs: { isSidebarOpen: false, pluggableId: "" } },
  };
  const store = createStore(
    (state: typeof initial = initial, action: { type: string }) => {
      if (action.type === "A" || action.type === "B")
        return {
          ...state,
          entities: {
            ...state.entities,
            channels: {
              ...state.entities.channels,
              currentChannelId: action.type.toLowerCase(),
            },
          },
        };
      if (["SHOW", "HIDE", "THREAD"].includes(action.type))
        return {
          ...state,
          views: {
            rhs: {
              isSidebarOpen: action.type !== "HIDE",
              pluggableId: action.type === "SHOW" ? sidebar.id : "",
            },
          },
        };
      return state;
    },
  );
  const requests: Array<(allowed: boolean) => void> = [];
  vi.stubGlobal(
    "fetch",
    () =>
      new Promise<Response>((resolve) =>
        requests.push((allowed) =>
          resolve(Response.json({ events: [], total: 0, auto_open: allowed })),
        ),
      ),
  );
  window.history.replaceState(null, "", "/team/channels/deploys");
  const { stop, refresh } = watchChannelEntry(
    { ...store, getState: () => store.getState() as unknown as GlobalState },
    sidebar,
  );
  return {
    store,
    stop,
    refresh,
    requests,
    rhs: () => store.getState().views.rhs,
    go: (channel: "A" | "B") => {
      window.history.replaceState(
        null,
        "",
        channel === "A" ? "/team/channels/deploys" : "/team/channels/general",
      );
      store.dispatch({ type: channel });
    },
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("opens once on entry, respects manual close, and releases only its own automatic panel on exit", async () => {
  const { store, requests, go, rhs, stop } = setup();
  try {
    requests[0](true);
    await vi.waitFor(() => expect(rhs().pluggableId).toBe(sidebar.id));
    store.dispatch({ type: "HIDE" });
    store.dispatch({ type: "websocket" });
    expect(rhs().isSidebarOpen).toBe(false);
    expect(requests).toHaveLength(1);
    go("B");
    go("A");
    requests[2](true);
    await vi.waitFor(() => expect(rhs().pluggableId).toBe(sidebar.id));
    go("B");
    expect(rhs().isSidebarOpen).toBe(false);
  } finally {
    stop();
  }
});
it("ignores a previous channel's late opt-in while the current channel is closed by default", async () => {
  const { requests, go, rhs, stop, store } = setup();
  const updates = vi.fn();
  const unsubscribe = store.subscribe(updates);
  try {
    go("B");
    requests[0](true);
    requests[1](false);
    // Only the navigation and the current channel's unread response reach Redux.
    await vi.waitFor(() => expect(updates).toHaveBeenCalledTimes(2));
    expect(rhs().isSidebarOpen).toBe(false);
  } finally {
    unsubscribe();
    stop();
  }
});

it("respects a thread opened and manually closed before the channel decision arrives", async () => {
  const { store, requests, rhs, stop } = setup();
  try {
    store.dispatch({ type: "THREAD" });
    store.dispatch({ type: "HIDE" });
    const applied = vi.fn();
    const unsubscribe = store.subscribe(applied);
    requests[0](true);
    await vi.waitFor(() => expect(applied).toHaveBeenCalledOnce());
    unsubscribe();
    expect(rhs().isSidebarOpen).toBe(false);
  } finally {
    stop();
  }
});

it("refreshes unread activity after reconnect without reopening a manually closed sidebar", async () => {
  const { store, requests, refresh, rhs, stop } = setup();
  try {
    requests[0](true);
    await vi.waitFor(() => expect(rhs().pluggableId).toBe(sidebar.id));
    store.dispatch({ type: "HIDE" });
    const applied = vi.fn();
    const unsubscribe = store.subscribe(applied);
    refresh();
    requests[1](true);
    await vi.waitFor(() => expect(applied).toHaveBeenCalledOnce());
    expect(rhs().isSidebarOpen).toBe(false);
    unsubscribe();
  } finally {
    stop();
  }
});

it("treats a channel post permalink and its canonical URL as the same visit", async () => {
  const { store, requests, rhs, stop } = setup();
  try {
    requests[0](true);
    await vi.waitFor(() => expect(rhs().pluggableId).toBe(sidebar.id));
    window.history.replaceState(
      null,
      "",
      "/team/channels/DEPLOYS/abcdefghijklmnopqrstuvwxyz",
    );
    store.dispatch({ type: "ROUTE" });
    expect(rhs().pluggableId).toBe(sidebar.id);
    store.dispatch({ type: "HIDE" });
    window.history.replaceState(null, "", "/team/channels/deploys");
    store.dispatch({ type: "ROUTE" });
    expect(requests).toHaveLength(1);
    expect(rhs().isSidebarOpen).toBe(false);
  } finally {
    stop();
  }
});

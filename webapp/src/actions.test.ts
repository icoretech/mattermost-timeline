import type { GlobalState } from "@mattermost/types/store";
import { vi } from "vitest";
import {
  addReaction,
  CLEAR_NEW_EVENT_FLAG,
  clearNewEventFlag,
  fetchReactionUsers,
  MARK_EVENTS_READ,
  markVisibleEventsRead,
  OPTIMISTIC_REACTION,
  parseNewEventWebSocket,
  parseReactionWebSocket,
  parseUpdatedEventWebSocket,
  RECEIVED_CONTEXT_UNREAD_EVENTS,
  RECEIVED_EVENT_REACTIONS,
  RECEIVED_EVENTS,
  RECEIVED_NEW_EVENT,
  RECEIVED_REACTION_UPDATED,
  RECEIVED_UPDATED_EVENT,
  receivedNewEvent,
  removedEvent,
  removeReaction,
  SET_ERROR,
  SET_LOADING,
} from "./actions";
import { fetchEvents, refreshUnreadEvents } from "./feed_requests";
import reducer from "./reducer";
import { isEventEntry } from "./timeline_validation";

describe("action creators", () => {
  it("receivedNewEvent creates correct action", () => {
    const event = {
      id: "e1",
      team_id: "t1",
      timestamp: 1000,
      title: "Test",
      event_type: "info",
    };
    const action = receivedNewEvent(event);
    expect(action.type).toBe(RECEIVED_NEW_EVENT);
    expect(action.event).toBe(event);
  });

  it("clearNewEventFlag creates correct action", () => {
    const action = clearNewEventFlag("e1");
    expect(action.type).toBe(CLEAR_NEW_EVENT_FLAG);
    expect(action.eventId).toBe("e1");
  });
});

describe("parseNewEventWebSocket", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses valid JSON and returns action", () => {
    const event = {
      id: "e1",
      team_id: "t1",
      timestamp: 1000,
      title: "Test",
      event_type: "info",
    };
    const result = parseNewEventWebSocket(JSON.stringify(event));
    expect(result).not.toBeNull();
    expect(result?.type).toBe(RECEIVED_NEW_EVENT);
    expect(result?.event?.id).toBe("e1");
  });

  it("returns null for invalid JSON", () => {
    const result = parseNewEventWebSocket("not-json");
    expect(result).toBeNull();
  });

  it("returns null for valid JSON with the wrong event shape", () => {
    const result = parseNewEventWebSocket(
      JSON.stringify({ id: "e1", title: "missing required fields" }),
    );
    expect(result).toBeNull();
  });

  it("validates updated event payloads before creating an action", () => {
    const result = parseUpdatedEventWebSocket(
      JSON.stringify({ id: "e1", team_id: "t1", timestamp: "1000" }),
    );
    expect(result).toBeNull();
  });
});

describe("parseReactionWebSocket", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses valid reaction payloads and returns an action", () => {
    const result = parseReactionWebSocket(
      JSON.stringify({
        event_id: "e1",
        icon: "eyes",
        count: 2,
        user_ids: ["u1", "u2"],
      }),
    );

    expect(result).toEqual({
      type: RECEIVED_REACTION_UPDATED,
      eventId: "e1",
      icon: "eyes",
      count: 2,
      userIds: ["u1", "u2"],
    });
  });

  it("returns null for invalid reaction payloads", () => {
    expect(parseReactionWebSocket("not-json")).toBeNull();
  });

  it("returns null when parsed reaction payloads have the wrong shape", () => {
    expect(
      parseReactionWebSocket(
        JSON.stringify({
          event_id: "e1",
          icon: "eyes",
          count: "2",
          user_ids: ["u1", "u2"],
        }),
      ),
    ).toBeNull();
  });
});

describe("fetchReactionUsers", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns reaction user IDs from successful responses", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ user_ids: ["u1", "u2"] }),
    } as Response);

    await expect(fetchReactionUsers("e1", "eyes")).resolves.toEqual([
      "u1",
      "u2",
    ]);
  });

  it("rejects failed responses before parsing the body", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      json: vi.fn(),
    } as unknown as Response);

    await expect(fetchReactionUsers("e1", "eyes")).rejects.toThrow(
      "Failed to fetch reaction users",
    );
  });

  it("rejects successful responses with the wrong body shape", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ user_ids: [42] }),
    } as Response);

    await expect(fetchReactionUsers("e1", "eyes")).rejects.toThrow(
      "Invalid reaction users response",
    );
  });
});

describe("reaction mutation thunks", () => {
  const mockDispatch = vi.fn();
  const validReactionMap = {
    eyes: {
      count: 1,
      self: true,
      recent_users: ["u1"],
    },
  };

  beforeEach(() => {
    mockDispatch.mockClear();
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends a second reaction for the same event only after the first write settles", async () => {
    const first = Promise.withResolvers<Response>();
    const fetch = vi.mocked(globalThis.fetch);
    fetch
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json({}));
    const added = addReaction("sample", "eyes")(mockDispatch);
    const removed = removeReaction("sample", "eyes")(mockDispatch);
    try {
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      first.resolve(Response.json(validReactionMap));
      await Promise.all([added, removed]);
    }
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
    expect(mockDispatch).toHaveBeenLastCalledWith({
      type: RECEIVED_EVENT_REACTIONS,
      eventId: "sample",
      reactions: {},
    });
  });
  it.each(["eyes", "heart"])(
    "preserves newer socket updates to %s while an HTTP acknowledgement is in flight",
    async (icon) => {
      const event = {
        id: "sample",
        team_id: "team",
        title: "sample",
        event_type: "info",
        timestamp: 1,
      };
      let pluginState = reducer(undefined, {
        type: RECEIVED_EVENTS,
        events: [event],
        total: 1,
        teamId: "team",
      });
      const getState = () =>
        ({
          "plugins-ch.icorete.mattermost-timeline": pluginState,
        }) as unknown as GlobalState;
      const dispatch = <A extends Parameters<typeof reducer>[1]>(
        action: A,
      ): A => {
        pluginState = reducer(pluginState, action);
        return action;
      };
      const response = Promise.withResolvers<Response>();
      vi.mocked(globalThis.fetch).mockReturnValueOnce(response.promise);
      const saved = addReaction(event.id, "eyes")(dispatch, getState);
      const remoteUsers = icon === "eyes" ? ["me", "other"] : ["other"];
      dispatch({
        type: RECEIVED_REACTION_UPDATED,
        eventId: event.id,
        icon,
        count: remoteUsers.length,
        userIds: remoteUsers,
        currentUserId: "me",
      });
      response.resolve(
        Response.json({ eyes: { count: 1, self: true, recent_users: ["me"] } }),
      );
      await saved;
      expect(pluginState.events[0].client_reactions?.[icon]).toEqual({
        count: remoteUsers.length,
        self: icon === "eyes",
        recent_users: remoteUsers,
      });
      expect(pluginState.events[0].client_reactions?.eyes?.self).toBe(true);
    },
  );

  it("returns the validated reaction map after adding a reaction", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(validReactionMap),
    } as Response);

    await expect(addReaction("e1", "eyes")(mockDispatch)).resolves.toEqual(
      validReactionMap,
    );
    expect(mockDispatch).toHaveBeenLastCalledWith({
      type: RECEIVED_EVENT_REACTIONS,
      eventId: "e1",
      reactions: validReactionMap,
    });
  });

  it("rejects and rolls back addReaction when the response shape is invalid", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(null),
    } as Response);

    await expect(addReaction("e1", "eyes")(mockDispatch)).rejects.toThrow(
      "error.invalidResponse",
    );

    expect(mockDispatch).toHaveBeenLastCalledWith({
      type: OPTIMISTIC_REACTION,
      eventId: "e1",
      icon: "eyes",
      optimisticAction: "remove",
    });
  });

  it("returns the validated reaction map after removing a reaction", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(validReactionMap),
    } as Response);

    await expect(removeReaction("e1", "eyes")(mockDispatch)).resolves.toEqual(
      validReactionMap,
    );
    expect(mockDispatch).toHaveBeenLastCalledWith({
      type: RECEIVED_EVENT_REACTIONS,
      eventId: "e1",
      reactions: validReactionMap,
    });
  });

  it("rejects and rolls back removeReaction when the response shape is invalid", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ eyes: { count: "1" } }),
    } as Response);

    await expect(removeReaction("e1", "eyes")(mockDispatch)).rejects.toThrow(
      "error.invalidResponse",
    );

    expect(mockDispatch).toHaveBeenLastCalledWith({
      type: OPTIMISTIC_REACTION,
      eventId: "e1",
      icon: "eyes",
      optimisticAction: "add",
    });
  });
});

describe("timeline event validation", () => {
  const minimalEvent = {
    id: "e1",
    team_id: "t1",
    timestamp: 1000,
    title: "Minimal",
    event_type: "info",
  };

  it("accepts the legacy minimal event shape", () => {
    expect(isEventEntry(minimalEvent)).toBe(true);
  });

  it("accepts closed events from the API and websocket updates", () => {
    const event = { ...minimalEvent, status: "closed" };

    expect(isEventEntry(event)).toBe(true);
    expect(parseUpdatedEventWebSocket(JSON.stringify(event))).toEqual({
      type: RECEIVED_UPDATED_EVENT,
      event,
    });
  });

  it("accepts events with every optional metadata field", () => {
    expect(
      isEventEntry({
        ...minimalEvent,
        message: "Deploy started",
        link: "https://example.com/deploy",
        links: [{ url: "https://example.com/logs", label: "logs" }],
        source: "github-actions",
        external_id: "deploy-123",
        severity: "critical",
        status: "running",
        environment: "staging",
        expires_at: 2000,
        pinned: true,
        resolved_at: 3000,
        channels: ["town-square"],
        client_reactions: {
          eyes: { count: 1, self: false, recent_users: ["user-1"] },
        },
      }),
    ).toBe(true);
  });

  it.each([
    ["unknown severity", { severity: "urgent" }],
    ["unknown status", { status: "queued" }],
    ["non-numeric expires_at", { expires_at: "tomorrow" }],
    ["non-finite resolved_at", { resolved_at: Number.NaN }],
  ])("rejects events with %s metadata", (_name, metadata) => {
    expect(isEventEntry({ ...minimalEvent, ...metadata })).toBe(false);
  });
});

describe("fetchEvents", () => {
  const mockDispatch = vi.fn();

  beforeEach(() => {
    mockDispatch.mockClear();
    globalThis.fetch = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("dispatches loading, then events on success", async () => {
    const events = [
      {
        id: "e1",
        team_id: "t1",
        timestamp: 1000,
        title: "Test",
        event_type: "info",
      },
    ];
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events, total: 1 }),
    } as Response);

    await fetchEvents("t1")(mockDispatch);

    const types = mockDispatch.mock.calls.map(
      (c: unknown[]) => (c[0] as { type: string }).type,
    );
    expect(types[0]).toBe(SET_LOADING);
    expect(types[1]).toBe(SET_ERROR);
    expect(types[2]).toBe(RECEIVED_EVENTS);
    expect(types[3]).toBe(SET_LOADING);

    const receivedAction = mockDispatch.mock.calls.find(
      (c: unknown[]) => (c[0] as { type: string }).type === RECEIVED_EVENTS,
    );
    expect(receivedAction?.[0]).toMatchObject({ unreadEventIds: [] });
  });

  it("reloads an overlapped snapshot so an old GET cannot restore a removed event", async () => {
    const event = {
      id: "old",
      title: "old",
      team_id: "t1",
      channels: ["c1"],
      event_type: "info",
      timestamp: 1000,
    };
    let pluginState = reducer(undefined, {
      type: RECEIVED_EVENTS,
      events: [event],
      total: 1,
      teamId: "t1",
      channelId: "c1",
    });
    const getState = () =>
      ({
        "plugins-ch.icorete.mattermost-timeline": pluginState,
      }) as unknown as GlobalState;
    const dispatch = <A extends Parameters<typeof reducer>[1]>(
      action: A,
    ): A => {
      pluginState = reducer(pluginState, action);
      return action;
    };
    const first = Promise.withResolvers<Response>();
    vi.mocked(globalThis.fetch)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json({ events: [], total: 0 }));
    const pending = fetchEvents("t1", { channelId: "c1" })(dispatch, getState);
    dispatch(removedEvent("t1", "old", "c1"));
    first.resolve(Response.json({ events: [event], total: 1 }));
    await pending;
    expect(pluginState.events).toEqual([]);
  });
  it("stops retrying a list that changes during every response", async () => {
    let revision = 0;
    const getState = () =>
      ({
        "plugins-ch.icorete.mattermost-timeline": {
          currentUserId: "viewer",
          websocketRevision: revision,
        },
      }) as unknown as GlobalState;
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      revision++;
      return Response.json({ events: [], total: 0 });
    });

    await fetchEvents("t1")(mockDispatch, getState);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    expect(mockDispatch).toHaveBeenCalledWith({
      type: SET_ERROR,
      error: "error.load",
    });
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: RECEIVED_EVENTS }),
    );
  });

  it("keeps the no-filter events URL compatible", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events: [], total: 0 }),
    } as Response);

    await fetchEvents("t1")(mockDispatch);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/plugins/ch.icorete.mattermost-timeline/api/v1/events?team_id=t1&offset=0&limit=50",
      expect.objectContaining({
        headers: { "X-Requested-With": "XMLHttpRequest" },
      }),
    );
  });

  it("serializes event fetch filters into query parameters", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events: [], total: 0 }),
    } as Response);

    await fetchEvents("t1", {
      channelId: "c1",
      filters: {
        q: "deploy failed",
        eventType: "deploy",
        source: "github-actions",
        severity: "critical",
        status: "open",
        environment: "staging",
        pinned: true,
        active: true,
        unread: true,
      },
    })(mockDispatch);

    const url = new URL(
      String(vi.mocked(globalThis.fetch).mock.calls[0][0]),
      "https://mattermost.example.com",
    );
    expect(url.searchParams.get("team_id")).toBe("t1");
    expect(url.searchParams.get("offset")).toBe("0");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("channel_id")).toBe("c1");
    expect(url.searchParams.get("q")).toBe("deploy failed");
    expect(url.searchParams.get("event_type")).toBe("deploy");
    expect(url.searchParams.get("source")).toBe("github-actions");
    expect(url.searchParams.get("severity")).toBe("critical");
    expect(url.searchParams.get("status")).toBe("open");
    expect(url.searchParams.get("environment")).toBe("staging");
    expect(url.searchParams.get("pinned")).toBe("true");
    expect(url.searchParams.get("active")).toBe("true");
    expect(url.searchParams.get("unread")).toBe("true");
  });

  it("dispatches error on fetch failure", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error("network"));

    await fetchEvents("t1")(mockDispatch);

    const types = mockDispatch.mock.calls.map(
      (c: unknown[]) => (c[0] as { type: string }).type,
    );
    expect(types).toContain(SET_ERROR);
    expect(types).toContain(SET_LOADING);
  });

  it("ignores aborted event fetches without overwriting state", async () => {
    const controller = new AbortController();
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    vi.mocked(globalThis.fetch).mockRejectedValue(abortError);

    const thunk = fetchEvents("t1", {
      signal: controller.signal,
    });
    controller.abort();
    await thunk(mockDispatch);

    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith({
      type: SET_LOADING,
      loading: true,
    });
  });

  it("dispatches error on non-ok response", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      status: 500,
    } as Response);

    await fetchEvents("t1")(mockDispatch);

    const errorAction = mockDispatch.mock.calls.find(
      (c: unknown[]) => (c[0] as { type: string }).type === SET_ERROR,
    );
    expect(errorAction).toBeDefined();
  });

  it("dispatches error when the events response shape is invalid", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events: [{ id: "e1" }], total: 1 }),
    } as Response);

    await fetchEvents("t1")(mockDispatch);

    const errorAction = mockDispatch.mock.calls.find(
      (c: unknown[]) => (c[0] as { type: string }).type === SET_ERROR,
    );
    expect(errorAction?.[0]).toMatchObject({
      type: SET_ERROR,
      error: "error.invalidResponse",
    });
  });

  it("sets append=true when offset > 0", async () => {
    const events = [
      {
        id: "e2",
        team_id: "t1",
        timestamp: 2000,
        title: "Test2",
        event_type: "info",
      },
    ];
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events, total: 2 }),
    } as Response);

    await fetchEvents("t1", { offset: 50 })(mockDispatch);

    const receivedAction = mockDispatch.mock.calls.find(
      (c: unknown[]) => (c[0] as { type: string }).type === RECEIVED_EVENTS,
    );
    expect(receivedAction).toBeDefined();
    expect(receivedAction?.[0]).toMatchObject({ append: true });
  });
});

describe("unread thunks", () => {
  const mockDispatch = vi.fn();

  beforeEach(() => {
    mockDispatch.mockClear();
    globalThis.fetch = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refreshUnreadEvents dispatches context unread ids without SET_ERROR", async () => {
    const events = [
      {
        id: "e1",
        team_id: "t1",
        timestamp: 1000,
        title: "visible",
        event_type: "info",
      },
    ];
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ events, unread_events: events, total: 1 }),
    } as Response);

    await refreshUnreadEvents("t1", "c1")(mockDispatch);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/plugins/ch.icorete.mattermost-timeline/api/v1/events?team_id=t1&offset=0&limit=50&channel_id=c1",
      { headers: { "X-Requested-With": "XMLHttpRequest" } },
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: RECEIVED_CONTEXT_UNREAD_EVENTS,
      teamId: "t1",
      channelId: "c1",
      visibleEvents: events,
      unreadEventIds: ["e1"],
    });
    expect(
      mockDispatch.mock.calls.some(
        (c: unknown[]) => (c[0] as { type: string }).type === SET_ERROR,
      ),
    ).toBe(false);
  });

  it("refreshUnreadEvents logs failures without dispatching", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({ ok: false } as Response);

    await refreshUnreadEvents("t1")(mockDispatch);

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Event Feed: failed to refresh unread events",
      expect.any(Error),
    );
  });

  it("markVisibleEventsRead posts to the server before clearing locally", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          version: 1,
          context_read_at: { c1: 1000 },
          seen_events: { e1: 1000 },
        }),
    } as Response);

    await markVisibleEventsRead("t1", "c1", ["e1"])(mockDispatch);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/plugins/ch.icorete.mattermost-timeline/api/v1/events/read",
      expect.objectContaining({
        method: "POST",
        headers: {
          "X-Requested-With": "XMLHttpRequest",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          team_id: "t1",
          channel_id: "c1",
          event_ids: ["e1"],
        }),
      }),
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: MARK_EVENTS_READ,
      teamId: "t1",
      eventIds: ["e1"],
    });
  });

  it("markVisibleEventsRead accepts omitted empty read-state maps", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ version: 1 }),
    } as Response);

    await markVisibleEventsRead("t1", "", ["e1"])(mockDispatch);

    expect(mockDispatch).toHaveBeenCalledWith({
      type: MARK_EVENTS_READ,
      teamId: "t1",
      eventIds: ["e1"],
    });
  });

  it("sends acknowledged revisions in bounded requests under a Mattermost subpath", async () => {
    vi.stubGlobal("basename", "/chat/");
    const cookie = vi
      .spyOn(document, "cookie", "get")
      .mockReturnValue("MMCSRF=fixture-csrf");
    const ids = Array.from({ length: 105 }, (_, i) => `id-${i}`);
    const seenAt = Object.fromEntries(ids.map((id, i) => [id, i + 1]));
    vi.mocked(globalThis.fetch).mockImplementation(async () =>
      Response.json({ version: 1 }),
    );
    try {
      await markVisibleEventsRead("team", "channel", ids, seenAt)(mockDispatch);
      const calls = vi.mocked(globalThis.fetch).mock.calls;
      expect(
        calls.map((call) => JSON.parse(String(call[1]?.body)).event_ids.length),
      ).toEqual([100, 5]);
      for (const [url, opts] of calls) {
        expect(url).toBe(
          "/chat/plugins/ch.icorete.mattermost-timeline/api/v1/events/read",
        );
        expect(new Headers(opts?.headers).get("X-CSRF-Token")).toBe(
          "fixture-csrf",
        );
        const body = JSON.parse(String(opts?.body));
        expect(body.seen_at).toEqual(
          Object.fromEntries(
            ids
              .filter((id) => body.event_ids.includes(id))
              .map((id) => [id, seenAt[id]]),
          ),
        );
      }
    } finally {
      cookie.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it("markVisibleEventsRead rejects invalid read state responses", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ version: 1, context_read_at: { c1: Number.NaN } }),
    } as Response);

    await expect(
      markVisibleEventsRead("t1", "", ["e1"])(mockDispatch),
    ).rejects.toThrow("error.invalidResponse");
    expect(mockDispatch).not.toHaveBeenCalled();
  });
});

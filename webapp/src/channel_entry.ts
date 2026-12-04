import type { GlobalState } from "@mattermost/types/store";
import type { Store } from "redux";
import { refreshUnreadEvents } from "./actions";
import { isRecord } from "./timeline_validation";
import type { PluginRegistry } from "./types/mattermost-webapp";

type Sidebar = ReturnType<PluginRegistry["registerRightHandSidebarComponent"]>;

// The public plugin API opens/closes our panel. The host exposes no equivalent
// "is the sidebar free?" action. Unknown host state must preserve the sidebar.
function sidebarState(state: GlobalState) {
  const views =
    "views" in state && isRecord(state.views) ? state.views : undefined;
  const rhs = views && isRecord(views.rhs) ? views.rhs : undefined;
  return {
    free:
      rhs?.isSidebarOpen === false && !views?.rhsSuppressed && !rhs.isMenuOpen,
    id: rhs?.pluggableId,
  };
}

export function watchChannelEntry(
  store: Pick<Store<GlobalState>, "dispatch" | "getState" | "subscribe">,
  sidebar: Sidebar,
) {
  let visit = "";
  let pending: AbortController | undefined;
  let mayOpen = false;
  let openedAutomatically = false;

  function check() {
    const state = store.getState();
    const { teams, channels, users } = state.entities;
    const channel = channels.channels?.[channels.currentChannelId];
    const team = teams.teams?.[teams.currentTeamId];
    const path = window.location.pathname.replace(/\/$/, "");
    const inChannel =
      !!team &&
      !!channel &&
      channel.team_id === team.id &&
      path === `${window.basename || ""}/${team.name}/channels/${channel.name}`;
    const inDirect =
      !!team &&
      !!channel &&
      (channel.type === "D" || channel.type === "G") &&
      path.startsWith(`${window.basename || ""}/${team.name}/messages/`);
    const key =
      (inChannel || inDirect) && users.currentUserId
        ? `${users.currentUserId}:${team.id}:${channel.id}`
        : "";
    const rhs = sidebarState(state);
    if (openedAutomatically && rhs.id !== sidebar.id)
      openedAutomatically = false;
    if (visit === key) {
      if (!rhs.free) mayOpen = false;
      return;
    }
    visit = key;
    pending?.abort();
    mayOpen = rhs.free;
    if (openedAutomatically) {
      openedAutomatically = false;
      store.dispatch(sidebar.hideRHSPlugin);
      mayOpen = sidebarState(store.getState()).free;
    }
    if (!key || !channel || !team) return;
    const controller = new AbortController();
    pending = controller;
    void refreshUnreadEvents(
      team.id,
      channel.id,
      controller.signal,
    )(store.dispatch).then((allowed) => {
      if (
        inChannel &&
        allowed &&
        !controller.signal.aborted &&
        mayOpen &&
        sidebarState(store.getState()).free
      ) {
        mayOpen = false;
        openedAutomatically = true;
        store.dispatch(sidebar.showRHSPlugin);
      }
    });
  }

  const unsubscribe = store.subscribe(check);
  const unlisten = window.WebappUtils?.browserHistory?.listen(check);
  check();
  return () => {
    pending?.abort();
    unsubscribe();
    unlisten?.();
  };
}

import type { GlobalState } from "@mattermost/types/store";
import type { Store } from "redux";
import { refreshUnreadEvents } from "./feed_requests";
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

  function check(refresh = false) {
    const state = store.getState();
    const { teams, channels, users } = state.entities;
    const channel = channels.channels?.[channels.currentChannelId];
    const team = teams.teams?.[teams.currentTeamId];
    const path = window.location.pathname.replace(/\/$/, "");
    const teamPath = team && `${window.basename || ""}/${team.name}/`;
    const route =
      teamPath && path.startsWith(teamPath) ? path.slice(teamPath.length) : "";
    // ChannelIdentifierRouter accepts a case-insensitive channel name and an
    // optional post id; it removes the post id without leaving the channel.
    const channelRoute = /^channels\/([a-z0-9_-]+)(?:\/[a-z0-9]{26})?$/i.exec(
      route,
    );
    const inChannel =
      !!team &&
      !!channel &&
      channel.team_id === team.id &&
      channelRoute?.[1].toLowerCase() === channel.name;
    const inDirect =
      !!channel &&
      (channel.type === "D" || channel.type === "G") &&
      route.startsWith("messages/");
    const key =
      (inChannel || inDirect) && users.currentUserId
        ? `${users.currentUserId}:${team.id}:${channel.id}`
        : "";
    const rhs = sidebarState(state);
    if (openedAutomatically && rhs.id !== sidebar.id)
      openedAutomatically = false;
    if (visit === key) {
      if (!rhs.free) mayOpen = false;
      if (!refresh) return;
    } else {
      visit = key;
      mayOpen = rhs.free;
      if (openedAutomatically) {
        openedAutomatically = false;
        store.dispatch(sidebar.hideRHSPlugin);
        mayOpen = sidebarState(store.getState()).free;
      }
    }
    pending?.abort();
    if (!key || !channel || !team) return;
    const controller = new AbortController();
    pending = controller;
    void refreshUnreadEvents(
      team.id,
      channel.id,
      controller.signal,
    )(store.dispatch, store.getState).then((allowed) => {
      if (
        !refresh &&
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
  const unlisten = window.WebappUtils?.browserHistory?.listen(() => check());
  check();
  return {
    refresh: () => check(true),
    stop: () => {
      pending?.abort();
      unsubscribe();
      unlisten?.();
    },
  };
}

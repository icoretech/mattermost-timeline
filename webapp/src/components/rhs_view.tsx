import type { GlobalState } from "@mattermost/types/store";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { shallowEqual, useDispatch, useSelector, useStore } from "react-redux";
import type { Dispatch } from "redux";
import {
  addReaction,
  clearNewEventFlag,
  clearUpdatedEventFlag,
  type EventFeedThunk,
  fetchReactionUsers,
  removeReaction,
  SET_ERROR,
} from "../actions";
import { useMessages } from "../i18n";
import { pluginURL } from "../plugin_url";
import {
  getCurrentChannelId,
  getCurrentTeamId,
  getCurrentTimelineUnreadEventIds,
  getPluginState,
  getTimestampDisplayPreferences,
} from "../selectors";
import { errorKey } from "../timeline_errors";
import type { EventEntry, TimelineUser } from "../types/timeline";
import { useTimelineEventGroups } from "./timeline_event_groups";
import TimelineEventList from "./timeline_event_list";
import { useTimelineFetch } from "./timeline_fetch";
import TimelineFilterToolbar from "./timeline_filter_toolbar";
import { useTimelineFilters } from "./timeline_filters";
import { useTimelineReadTracking } from "./timeline_read_tracking";
import { useTimelineScrollPosition } from "./timeline_scroll";

import "../styles/timeline.scss";

// Mattermost host store supports thunk dispatch
type AppDispatch = Dispatch &
  ((thunk: EventFeedThunk<unknown>) => Promise<unknown> | unknown);

const emptyEvents: EventEntry[] = [];

const MARK_POPOUT_CONTEXT_READ = "TIMELINE_MARK_CONTEXT_READ";

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mediaQuery.matches);
    const handleChange = () => setPrefersReducedMotion(mediaQuery.matches);
    mediaQuery.addEventListener?.("change", handleChange);
    return () => mediaQuery.removeEventListener?.("change", handleChange);
  }, []);

  return prefersReducedMotion;
}

const RHSView: React.FC = () => {
  const { t } = useMessages();
  const dispatch = useDispatch<AppDispatch>();
  const listRef = useRef<HTMLDivElement>(null);
  const initialScrolledContextRef = useRef({ teamId: "", channelId: "" });
  const loadedContextRef = useRef({ teamId: "", channelId: "" });
  const readMarkedSignatureRef = useRef("");
  const lastFilterSignatureRef = useRef("");
  const prefersReducedMotion = usePrefersReducedMotion();

  const store = useStore<GlobalState>();
  const currentTeamId = useSelector(getCurrentTeamId);
  const currentChannelId = useSelector(getCurrentChannelId);
  const currentUnreadEventIds = useSelector(
    getCurrentTimelineUnreadEventIds,
    shallowEqual,
  );
  const {
    events: loadedEvents = emptyEvents,
    isLoading = false,
    error = null,
    newEventIds = [],
    updatedEventIds = [],
    websocketRevision = 0,
    reconnectRevision = 0,
    total = 0,
    timelineOrder = "oldest_first",
    enableReactions = true,
    viewTeamId = "",
    viewChannelId = "",
  } = useSelector(getPluginState) || {};
  // Never paint or mark the previous channel’s rows during the render before effect cleanup.
  const events =
    viewTeamId === currentTeamId && viewChannelId === currentChannelId
      ? loadedEvents
      : emptyEvents;
  const timestampDisplayPreferences = useSelector(
    getTimestampDisplayPreferences,
    shallowEqual,
  );

  const isOldestFirst = timelineOrder === "oldest_first";

  const {
    eventFilters,
    filterSetters,
    filterSignature,
    filterState,
    hasActiveFilters,
  } = useTimelineFilters();

  useEffect(() => {
    loadedContextRef.current = {
      teamId: viewTeamId,
      channelId: viewChannelId,
    };
  }, [viewTeamId, viewChannelId]);

  const { groupedEvents, renderedEvents, expiryRevision } =
    useTimelineEventGroups(events, isOldestFirst);

  const fetchNextPage = useTimelineFetch({
    currentChannelId,
    currentTeamId,
    dispatch,
    eventFilters,
    eventRevision:
      reconnectRevision +
      (hasActiveFilters ? websocketRevision : 0) +
      (eventFilters.active ? expiryRevision : 0),
    filterSignature,
    initialScrolledContextRef,
    lastFilterSignatureRef,
    loadedContextRef,
  });

  useTimelineScrollPosition({
    eventsCount: events.length,
    initialScrolledContextRef,
    isLoading,
    isOldestFirst,
    listRef,
    newEventCount: newEventIds.length,
    prefersReducedMotion,
    viewChannelId,
    viewTeamId,
  });

  const pendingRead = useTimelineReadTracking({
    currentChannelId,
    currentTeamId,
    currentUnreadEventIds,
    dispatch,
    error,
    isLoading,
    markPopoutContextRead: MARK_POPOUT_CONTEXT_READ,
    readMarkedSignatureRef,
    renderedEvents,
    viewChannelId,
    viewTeamId,
  });

  useEffect(() => {
    // With CSS animations disabled no animationend event will clear the flags.
    if (!prefersReducedMotion) return;
    for (const id of newEventIds) dispatch(clearNewEventFlag(id));
    for (const id of updatedEventIds) dispatch(clearUpdatedEventFlag(id));
  }, [dispatch, prefersReducedMotion, newEventIds, updatedEventIds]);

  const handleAnimationEnd = useCallback(
    (eventId: string) => {
      dispatch(clearNewEventFlag(eventId));
    },
    [dispatch],
  );

  const handleUpdateAnimationEnd = useCallback(
    (eventId: string) => {
      dispatch(clearUpdatedEventFlag(eventId));
    },
    [dispatch],
  );

  const handleLoadMore = useCallback(() => {
    void fetchNextPage(pendingRead.current);
  }, [fetchNextPage, pendingRead]);

  const getUser = useCallback(
    (userId: string): TimelineUser | undefined => {
      const state = store.getState();
      return state.entities.users.profiles[userId];
    },
    [store],
  );

  const handleReactionMutationFailure = useCallback(
    (error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      const message = errorKey(error, "error.reaction");
      console.error("Event Feed: failed to update reaction", error);
      dispatch({ type: SET_ERROR, error: message });
    },
    [dispatch],
  );

  const handleAddReaction = useCallback(
    (eventId: string, icon: string) => {
      void Promise.resolve(dispatch(addReaction(eventId, icon))).catch(
        handleReactionMutationFailure,
      );
    },
    [dispatch, handleReactionMutationFailure],
  );

  const handleRemoveReaction = useCallback(
    (eventId: string, icon: string) => {
      void Promise.resolve(dispatch(removeReaction(eventId, icon))).catch(
        handleReactionMutationFailure,
      );
    },
    [dispatch, handleReactionMutationFailure],
  );

  const handleFetchReactionUsers = useCallback(
    (eventId: string, icon: string): Promise<string[]> => {
      return fetchReactionUsers(eventId, icon);
    },
    [],
  );

  const loadMoreButton = !isLoading && events.length < total && (
    <button
      type="button"
      className="event-feed-load-more"
      onClick={handleLoadMore}
    >
      {t("timeline.loadOlder")}
    </button>
  );

  return (
    <div
      className="event-feed-timeline"
      aria-busy={isLoading ? "true" : undefined}
    >
      <TimelineFilterToolbar
        filterSetters={filterSetters}
        filterState={filterState}
      />
      <TimelineEventList
        emptyEndpoint={hasActiveFilters ? undefined : pluginURL("/webhook")}
        eventsCount={events.length}
        getUser={getUser}
        groupedEvents={groupedEvents}
        loadMoreButton={loadMoreButton}
        loadState={
          isLoading
            ? { kind: "loading" }
            : error
              ? { kind: "error", message: error }
              : { kind: "ready" }
        }
        listRef={listRef}
        newEventIds={newEventIds}
        onAnimationEnd={handleAnimationEnd}
        onUpdateAnimationEnd={handleUpdateAnimationEnd}
        reactions={
          enableReactions
            ? {
                onAddReaction: handleAddReaction,
                onFetchReactionUsers: handleFetchReactionUsers,
                onRemoveReaction: handleRemoveReaction,
              }
            : undefined
        }
        timestampDisplayPreferences={timestampDisplayPreferences}
        timelineOrder={timelineOrder}
        updatedEventIds={updatedEventIds}
      />
    </div>
  );
};

export default RHSView;

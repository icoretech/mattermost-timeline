import type { GlobalState } from "@mattermost/types/store";
import type { MutableRefObject } from "react";
import { useCallback, useEffect, useRef } from "react";
import { useStore } from "react-redux";
import type { Dispatch } from "redux";

import { clearEvents, type EventFeedThunk } from "../actions";
import { type EventFetchFilters, fetchEvents } from "../feed_requests";

import { getCurrentTimelineUnreadEventIds, getPluginState } from "../selectors";

type TimelineFetchDispatch = Dispatch &
  ((thunk: EventFeedThunk<unknown>) => Promise<unknown> | unknown);

type TimelineFetchArgs = {
  currentChannelId: string;
  currentTeamId: string;
  dispatch: TimelineFetchDispatch;
  eventFilters: EventFetchFilters;
  eventRevision: number;
  filterSignature: string;
  initialScrolledContextRef: MutableRefObject<{
    teamId: string;
    channelId: string;
  }>;
  lastFilterSignatureRef: MutableRefObject<string>;
  loadedContextRef: MutableRefObject<{ teamId: string; channelId: string }>;
};

export function useTimelineFetch({
  currentChannelId,
  currentTeamId,
  dispatch,
  eventFilters,
  eventRevision,
  filterSignature,
  initialScrolledContextRef,
  lastFilterSignatureRef,
  loadedContextRef,
}: TimelineFetchArgs) {
  const store = useStore<GlobalState>();
  const request = useRef<AbortController | null>(null);
  const lastEventRevisionRef = useRef(eventRevision);

  useEffect(() => {
    if (!currentTeamId) return undefined;

    const controller = new AbortController();
    request.current = controller;
    const sameContext =
      loadedContextRef.current.teamId === currentTeamId &&
      loadedContextRef.current.channelId === (currentChannelId || "");
    const sameFilters = lastFilterSignatureRef.current === filterSignature;
    const sameEvents = lastEventRevisionRef.current === eventRevision;

    if (!sameContext || !sameFilters) {
      initialScrolledContextRef.current = { teamId: "", channelId: "" };
    }
    if (!sameContext || !sameFilters || !sameEvents) {
      dispatch(clearEvents());
    }
    lastFilterSignatureRef.current = filterSignature;
    lastEventRevisionRef.current = eventRevision;

    dispatch(
      fetchEvents(currentTeamId, {
        channelId: currentChannelId || undefined,
        filters: eventFilters,
        signal: controller.signal,
      }),
    );

    return () => {
      controller.abort();
      request.current = null;
    };
  }, [
    dispatch,
    currentTeamId,
    currentChannelId,
    eventFilters,
    eventRevision,
    filterSignature,
    initialScrolledContextRef,
    lastFilterSignatureRef,
    loadedContextRef,
  ]);

  return useCallback(
    async (pendingRead: Promise<void> | null) => {
      const controller = request.current;
      if (!controller) return;
      // The server removes acknowledged rows from its unread result set.
      if (eventFilters.unread && pendingRead) await pendingRead;
      if (controller.signal.aborted) return;
      const state = store.getState();
      const page = getPluginState(state);
      if (!page || page.isLoading || page.events.length >= page.total) return;
      const unread = new Set(getCurrentTimelineUnreadEventIds(state));
      const offset = eventFilters.unread
        ? page.events.filter((event) => unread.has(event.id)).length
        : page.events.length;
      dispatch(
        fetchEvents(currentTeamId, {
          channelId: currentChannelId || undefined,
          offset,
          alreadyRead: page.events.length - offset,
          append: true,
          filters: eventFilters,
          signal: controller.signal,
        }),
      );
    },
    [dispatch, currentTeamId, currentChannelId, eventFilters, store],
  );
}

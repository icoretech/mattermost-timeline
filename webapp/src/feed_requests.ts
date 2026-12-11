import type { GlobalState } from "@mattermost/types/store";
import {
  type EventFeedDispatch,
  type EventFeedThunk,
  RECEIVED_CONTEXT_UNREAD_EVENTS,
  RECEIVED_EVENTS,
  SET_ERROR,
  SET_LOADING,
  type TimelineOrder,
} from "./actions";
import { pluginURL } from "./plugin_url";
import { getPluginState } from "./selectors";
import {
  errorKey,
  httpErrorKey,
  TimelineRequestError,
} from "./timeline_errors";
import { isEventEntry, isRecord, isTimelineOrder } from "./timeline_validation";
import type { EventEntry } from "./types/timeline";

export type EventFetchFilters = {
  q?: string;
  eventType?: string;
  source?: string;
  severity?: EventEntry["severity"] | "";
  status?: EventEntry["status"] | "";
  environment?: string;
  pinned?: boolean;
  active?: boolean;
  unread?: boolean;
};

type FetchEventsOptions = {
  offset?: number;
  limit?: number;
  channelId?: string;
  signal?: AbortSignal;
  append?: boolean;
  alreadyRead?: number;
  filters?: EventFetchFilters;
};

type EventsResponse = {
  auto_open?: boolean;
  events: EventEntry[];
  unread_events?: EventEntry[];
  total: number;
  timeline_order?: TimelineOrder;
  enable_reactions?: boolean;
};

function isEventsResponse(value: unknown): value is EventsResponse {
  if (!isRecord(value)) {
    return false;
  }

  return (
    Array.isArray(value.events) &&
    value.events.every(isEventEntry) &&
    (value.unread_events === undefined ||
      (Array.isArray(value.unread_events) &&
        value.unread_events.every(isEventEntry))) &&
    typeof value.total === "number" &&
    Number.isFinite(value.total) &&
    (value.timeline_order === undefined ||
      isTimelineOrder(value.timeline_order)) &&
    (value.enable_reactions === undefined ||
      typeof value.enable_reactions === "boolean")
  );
}

function buildEventsURL(
  teamId: string,
  offset: number,
  limit: number,
  channelId?: string,
  filters: EventFetchFilters = {},
) {
  const params = new URLSearchParams({
    team_id: teamId,
    offset: String(offset),
    limit: String(limit),
  });
  if (channelId) {
    params.set("channel_id", channelId);
  }
  if (filters.q) params.set("q", filters.q);
  if (filters.eventType) params.set("event_type", filters.eventType);
  if (filters.source) params.set("source", filters.source);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.status) params.set("status", filters.status);
  if (filters.environment) params.set("environment", filters.environment);
  if (filters.pinned !== undefined)
    params.set("pinned", String(filters.pinned));
  if (filters.active !== undefined)
    params.set("active", String(filters.active));
  if (filters.unread !== undefined)
    params.set("unread", String(filters.unread));
  return pluginURL(`/api/v1/events?${params.toString()}`);
}

// A list request can start before a newer websocket update or read acknowledgement
// and finish afterwards. Retry only overlapping snapshots, keeping paging/filter scope.
async function fetchEventPage(
  url: string,
  signal: AbortSignal | undefined,
  getState?: () => GlobalState,
) {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal?.throwIfAborted();
    const before = getState && getPluginState(getState());
    const response = await fetch(url, {
      headers: { "X-Requested-With": "XMLHttpRequest" },
      signal,
    });
    if (!response.ok)
      throw new TimelineRequestError(httpErrorKey(response.status));
    const data: unknown = await response.json();
    if (!isEventsResponse(data))
      throw new TimelineRequestError("error.invalidResponse");
    signal?.throwIfAborted();
    const after = getState && getPluginState(getState());
    if (before?.currentUserId !== after?.currentUserId)
      throw new DOMException("Timeline user changed", "AbortError");
    if (
      before?.websocketRevision === after?.websocketRevision &&
      before?.readRevision === after?.readRevision
    )
      return data;
  }
  throw new TimelineRequestError("error.load");
}

export function fetchEvents(
  teamId: string,
  {
    offset = 0,
    limit = 50,
    channelId,
    signal,
    append = offset > 0,
    alreadyRead = 0,
    filters = {},
  }: FetchEventsOptions = {},
): EventFeedThunk {
  return async (dispatch: EventFeedDispatch, getState?: () => GlobalState) => {
    dispatch({ type: SET_LOADING, loading: true });
    try {
      const url = buildEventsURL(teamId, offset, limit, channelId, filters);
      const data = await fetchEventPage(url, signal, getState);
      if (signal?.aborted) {
        return;
      }
      dispatch({ type: SET_ERROR, error: null });
      dispatch({
        type: RECEIVED_EVENTS,
        events: data.events,
        total: data.total + alreadyRead,
        append,
        timelineOrder: data.timeline_order || "oldest_first",
        enableReactions: data.enable_reactions,
        unreadEventIds: (data.unread_events || []).map((event) => event.id),
        teamId,
        channelId: channelId || "",
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        return;
      }
      const message = errorKey(error, "error.load");
      console.error("Event Feed: failed to fetch events", error);
      dispatch({ type: SET_ERROR, error: message });
    } finally {
      if (!signal?.aborted) {
        dispatch({ type: SET_LOADING, loading: false });
      }
    }
  };
}

function isAbortError(error: unknown) {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

export function refreshUnreadEvents(
  teamId: string,
  channelId = "",
  signal?: AbortSignal,
) {
  return async (dispatch: EventFeedDispatch, getState?: () => GlobalState) => {
    if (!teamId) return false;
    try {
      const data = await fetchEventPage(
        buildEventsURL(teamId, 0, 50, channelId),
        signal,
        getState,
      );
      if (signal?.aborted) return false;
      dispatch({
        type: RECEIVED_CONTEXT_UNREAD_EVENTS,
        teamId,
        channelId,
        visibleEvents: data.events,
        unreadEventIds: (data.unread_events || []).map((event) => event.id),
      });
      return data.auto_open === true;
    } catch (error) {
      if (!signal?.aborted && !isAbortError(error))
        console.error("Event Feed: failed to refresh unread events", error);
      return false;
    }
  };
}

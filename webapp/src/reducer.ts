import { combineReducers } from "redux";
import type { EventFeedAction } from "./actions";
import {
  CLEAR_EVENTS,
  CLEAR_NEW_EVENT_FLAG,
  CLEAR_UPDATED_EVENT_FLAG,
  MARK_EVENTS_READ,
  OPTIMISTIC_REACTION,
  RECEIVED_EVENT_REACTIONS,
  RECEIVED_EVENTS,
  RECEIVED_NEW_EVENT,
  RECEIVED_REACTION_UPDATED,
  RECEIVED_UPDATED_EVENT,
  RECONNECT,
  REMOVED_EVENT,
  SET_CURRENT_USER_ID,
  SET_ERROR,
  SET_LOADING,
} from "./actions";
import { events } from "./event_rows";
import type { EventFeedState } from "./types/timeline";
import { unreadEventIdsByContext } from "./unread_reducer";

function isLoading(state = false, action: EventFeedAction): boolean {
  switch (action.type) {
    case SET_LOADING:
      return action.loading;
    default:
      return state;
  }
}

function total(state = 0, action: EventFeedAction): number {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return action.total;
    case RECEIVED_NEW_EVENT:
      return state + 1;
    case CLEAR_EVENTS:
      return 0;
    default:
      return state;
  }
}

function newEventIds(state: string[] = [], action: EventFeedAction): string[] {
  switch (action.type) {
    case RECEIVED_NEW_EVENT:
      return state.includes(action.event.id)
        ? state
        : [...state, action.event.id];
    case RECEIVED_EVENTS:
      return action.append ? state : [];
    case CLEAR_EVENTS:
      return [];
    case CLEAR_NEW_EVENT_FLAG:
      return action.eventId
        ? state.filter((id) => id !== action.eventId)
        : state;
    default:
      return state;
  }
}

function updatedEventIds(
  state: string[] = [],
  action: EventFeedAction,
): string[] {
  switch (action.type) {
    case RECEIVED_UPDATED_EVENT:
      return state.includes(action.event.id)
        ? state
        : [...state, action.event.id];
    case RECEIVED_EVENTS:
      return action.append ? state : [];
    case CLEAR_EVENTS:
      return [];
    case CLEAR_UPDATED_EVENT_FLAG:
      return action.eventId
        ? state.filter((id) => id !== action.eventId)
        : state;
    default:
      return state;
  }
}

function readRevision(state = 0, action: EventFeedAction) {
  return action.type === MARK_EVENTS_READ ? state + 1 : state;
}

function reconnectRevision(state = 0, action: EventFeedAction): number {
  return action.type === RECONNECT ? state + 1 : state;
}

function websocketRevision(
  state: number | undefined = 0,
  action: EventFeedAction,
): number {
  switch (action.type) {
    case RECEIVED_NEW_EVENT:
    case RECEIVED_UPDATED_EVENT:
    case RECEIVED_REACTION_UPDATED:
    case RECEIVED_EVENT_REACTIONS:
    case OPTIMISTIC_REACTION:
      return state + 1;
    default:
      return state;
  }
}

function error(
  state: string | null = null,
  action: EventFeedAction,
): string | null {
  switch (action.type) {
    case SET_ERROR:
      return action.error;
    case RECEIVED_EVENTS:
      return null;
    case CLEAR_EVENTS:
      return null;
    default:
      return state;
  }
}

function timelineOrder(
  state: "oldest_first" | "newest_first" = "oldest_first",
  action: EventFeedAction,
): "oldest_first" | "newest_first" {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return (action.timelineOrder as "oldest_first" | "newest_first") || state;
    default:
      return state;
  }
}

function enableReactions(state = true, action: EventFeedAction): boolean {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return action.enableReactions ?? state;
    default:
      return state;
  }
}

function currentUserId(state = "", action: EventFeedAction): string {
  switch (action.type) {
    case SET_CURRENT_USER_ID:
      return action.currentUserId;
    default:
      return state;
  }
}

function viewTeamId(state = "", action: EventFeedAction): string {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return action.teamId ?? state;
    case CLEAR_EVENTS:
      return "";
    default:
      return state;
  }
}

function viewChannelId(state = "", action: EventFeedAction): string {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return action.channelId ?? state;
    case CLEAR_EVENTS:
      return "";
    default:
      return state;
  }
}

const eventFeedReducer = combineReducers({
  events,
  isLoading,
  error,
  total,
  newEventIds,
  updatedEventIds,
  websocketRevision,
  reconnectRevision,
  readRevision,
  unreadEventIdsByContext,
  timelineOrder,
  enableReactions,
  currentUserId,
  viewTeamId,
  viewChannelId,
});

function hasRevisions(
  state: EventFeedState,
): state is ReturnType<typeof eventFeedReducer> {
  return (
    state.websocketRevision !== undefined &&
    state.reconnectRevision !== undefined &&
    state.readRevision !== undefined
  );
}

export default function reducer(
  state: EventFeedState | undefined,
  action: EventFeedAction,
): EventFeedState {
  // Mattermost may retain plugin state when replacing a running webapp bundle.
  if (state && !hasRevisions(state)) {
    const unread = Object.fromEntries(
      Object.entries(state.unreadEventIdsByContext).map(([context, bucket]) => [
        context,
        Array.isArray(bucket)
          ? Object.fromEntries(bucket.map((id: string) => [id, 0]))
          : bucket,
      ]),
    );
    return reducer(
      {
        ...state,
        unreadEventIdsByContext: unread,
        websocketRevision: state.websocketRevision ?? 0,
        reconnectRevision: state.reconnectRevision ?? 0,
        readRevision: state.readRevision ?? 0,
      },
      action,
    );
  }
  if (
    action.type === SET_CURRENT_USER_ID &&
    state &&
    state.currentUserId !== action.currentUserId
  ) {
    return eventFeedReducer(undefined, action);
  }
  if (
    state &&
    (action.type === RECEIVED_NEW_EVENT ||
      action.type === RECEIVED_UPDATED_EVENT) &&
    !state.viewTeamId
  ) {
    return { ...state, websocketRevision: (state.websocketRevision ?? 0) + 1 };
  }
  if (
    state &&
    (action.type === RECEIVED_NEW_EVENT ||
      action.type === RECEIVED_UPDATED_EVENT)
  ) {
    const { event } = action;
    if (
      state.viewTeamId !== event.team_id ||
      (event.channels?.length && !event.channels.includes(state.viewChannelId))
    )
      return {
        ...state,
        websocketRevision: (state.websocketRevision ?? 0) + 1,
      };
    const existing = state.events.find((row) => row.id === event.id);
    if (
      existing &&
      (action.type === RECEIVED_NEW_EVENT ||
        existing.timestamp > event.timestamp)
    )
      return state;
  }
  if (state && action.type === REMOVED_EVENT) {
    const unread = unreadEventIdsByContext(
      state.unreadEventIdsByContext,
      action,
    );
    const existing = state.events.find(
      (row) => row.id === action.eventId && row.team_id === action.teamId,
    );
    // Membership in both the former and current audience can produce both
    // notifications. Remove only a row still representing the old scope.
    if (
      !existing ||
      (action.channelId
        ? state.viewChannelId !== action.channelId ||
          !existing.channels?.includes(action.channelId)
        : existing.channels?.length)
    ) {
      return {
        ...state,
        unreadEventIdsByContext: unread,
        websocketRevision: (state.websocketRevision ?? 0) + 1,
      };
    }
    return {
      ...state,
      events: state.events.filter((row) => row.id !== existing.id),
      total: Math.max(0, state.total - 1),
      updatedEventIds: state.updatedEventIds.filter((id) => id !== existing.id),
      newEventIds: state.newEventIds.filter((id) => id !== existing.id),
      unreadEventIdsByContext: unread,
      websocketRevision: (state.websocketRevision ?? 0) + 1,
    };
  }

  return eventFeedReducer(state, action);
}

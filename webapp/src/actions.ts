import type { GlobalState } from "@mattermost/types/store";
import type { Dispatch } from "redux";

import manifest from "./manifest";
import { pluginMutationHeaders, pluginURL } from "./plugin_url";
import { getPluginState } from "./selectors";

import { httpErrorKey, TimelineRequestError } from "./timeline_errors";
import {
  isEventEntry,
  isReactionSummaryMap,
  isRecord,
  isStringArray,
} from "./timeline_validation";

import type {
  EventEntry,
  EventFeedState,
  ReactionClientSummary,
  TimelineReadState,
} from "./types/timeline";

const pluginId = manifest.id as "ch.icorete.mattermost-timeline";

function actionType<const Suffix extends string>(
  suffix: Suffix,
): `${typeof pluginId}_${Suffix}` {
  return `${pluginId}_${suffix}`;
}

export const RECONNECT = actionType("reconnect");
export const REMOVED_EVENT = actionType("removed_event");
export const RECEIVED_EVENTS = actionType("received_events");
export const RECEIVED_NEW_EVENT = actionType("received_new_event");
export const RECEIVED_UPDATED_EVENT = actionType("received_updated_event");
export const CLEAR_NEW_EVENT_FLAG = actionType("clear_new_event_flag");
export const CLEAR_UPDATED_EVENT_FLAG = actionType("clear_updated_event_flag");
export const SET_LOADING = actionType("set_loading");
export const SET_ERROR = actionType("set_error");
export const RECEIVED_REACTION_UPDATED = actionType(
  "received_reaction_updated",
);
export const RECEIVED_EVENT_REACTIONS = actionType("received_event_reactions");
export const OPTIMISTIC_REACTION = actionType("optimistic_reaction");
export const CLEAR_EVENTS = actionType("clear_events");
export const SET_CURRENT_USER_ID = actionType("set_current_user_id");
export const RECEIVED_CONTEXT_UNREAD_EVENTS = actionType(
  "received_context_unread_events",
);
export const RECEIVED_UNREAD_EVENTS = actionType("received_unread_events");
export const MARK_EVENTS_READ = actionType("mark_events_read");

export type TimelineOrder = EventFeedState["timelineOrder"];

export type ReceivedEventsAction = {
  type: typeof RECEIVED_EVENTS;
  events: EventEntry[];
  total: number;
  append?: boolean;
  timelineOrder?: TimelineOrder;
  enableReactions?: boolean;
  unreadEventIds?: string[];
  teamId?: string;
  channelId?: string;
};
export type ReceivedNewEventAction = {
  type: typeof RECEIVED_NEW_EVENT;
  event: EventEntry;
};
export type ReceivedUpdatedEventAction = {
  type: typeof RECEIVED_UPDATED_EVENT;
  event: EventEntry;
};
export type ClearNewEventFlagAction = {
  type: typeof CLEAR_NEW_EVENT_FLAG;
  eventId: string;
};
export type ClearUpdatedEventFlagAction = {
  type: typeof CLEAR_UPDATED_EVENT_FLAG;
  eventId: string;
};
export type SetLoadingAction = { type: typeof SET_LOADING; loading: boolean };
export type SetErrorAction = { type: typeof SET_ERROR; error: string | null };
export type ReactionUpdatedAction = {
  type: typeof RECEIVED_REACTION_UPDATED;
  eventId: string;
  icon: string;
  count: number;
  userIds: string[];
  currentUserId?: string;
};
export type ReceivedEventReactionsAction = {
  type: typeof RECEIVED_EVENT_REACTIONS;
  eventId: string;
  reactions: Record<string, ReactionClientSummary>;
};
export type OptimisticReactionAction = {
  type: typeof OPTIMISTIC_REACTION;
  eventId: string;
  icon: string;
  optimisticAction: "add" | "remove";
};
export type ClearEventsAction = { type: typeof CLEAR_EVENTS };
export type SetCurrentUserIdAction = {
  type: typeof SET_CURRENT_USER_ID;
  currentUserId: string;
};
export type ReceivedContextUnreadEventsAction = {
  type: typeof RECEIVED_CONTEXT_UNREAD_EVENTS;
  teamId: string;
  channelId: string;
  visibleEvents: EventEntry[];
  unreadEventIds: string[];
};
export type ReceivedUnreadEventsAction = {
  type: typeof RECEIVED_UNREAD_EVENTS;
  events: EventEntry[];
};
type RemovedEventAction = {
  type: typeof REMOVED_EVENT;
  teamId: string;
  eventId: string;
  channelId: string;
};
export function removedEvent(
  teamId: string,
  eventId: string,
  channelId: string,
): RemovedEventAction {
  return { type: REMOVED_EVENT, teamId, eventId, channelId };
}

export type MarkEventsReadAction = {
  type: typeof MARK_EVENTS_READ;
  seenAt?: Record<string, number>;
  teamId: string;
  eventIds: string[];
};

export type EventFeedAction =
  | { type: typeof RECONNECT }
  | ReceivedEventsAction
  | ReceivedNewEventAction
  | ReceivedUpdatedEventAction
  | ClearNewEventFlagAction
  | ClearUpdatedEventFlagAction
  | SetLoadingAction
  | SetErrorAction
  | ReactionUpdatedAction
  | ReceivedEventReactionsAction
  | OptimisticReactionAction
  | ClearEventsAction
  | SetCurrentUserIdAction
  | ReceivedContextUnreadEventsAction
  | ReceivedUnreadEventsAction
  | RemovedEventAction
  | MarkEventsReadAction;

export type EventFeedDispatch = Dispatch<EventFeedAction>;
export type EventFeedThunk<TReturn = void> = (
  dispatch: EventFeedDispatch,
  getState?: () => GlobalState,
) => Promise<TReturn> | TReturn;

type ReactionUpdatedPayload = {
  event_id: string;
  icon: string;
  count: number;
  user_ids: string[];
};

type ReactionUsersResponse = {
  user_ids: string[];
};

function isFiniteNumberMap(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (item) => typeof item === "number" && Number.isFinite(item),
    )
  );
}

type TimelineReadStateResponse = {
  version: number;
  context_read_at?: Record<string, number>;
  seen_events?: Record<string, number>;
};

function isOptionalFiniteNumberMap(
  value: unknown,
): value is Record<string, number> | undefined {
  return value === undefined || isFiniteNumberMap(value);
}

function isTimelineReadStateResponse(
  value: unknown,
): value is TimelineReadStateResponse {
  return (
    isRecord(value) &&
    typeof value.version === "number" &&
    Number.isFinite(value.version) &&
    isOptionalFiniteNumberMap(value.context_read_at) &&
    isOptionalFiniteNumberMap(value.seen_events)
  );
}

async function parseTimelineReadStateResponse(
  response: Response,
): Promise<TimelineReadState> {
  const data: unknown = await response.json();
  if (!isTimelineReadStateResponse(data)) {
    throw new TimelineRequestError("error.invalidResponse");
  }
  return {
    version: data.version,
    context_read_at: data.context_read_at || {},
    seen_events: data.seen_events || {},
  };
}

function isReactionUpdatedPayload(
  value: unknown,
): value is ReactionUpdatedPayload {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.event_id === "string" &&
    typeof value.icon === "string" &&
    typeof value.count === "number" &&
    Number.isFinite(value.count) &&
    isStringArray(value.user_ids)
  );
}

function isReactionUsersResponse(
  value: unknown,
): value is ReactionUsersResponse {
  if (!isRecord(value)) {
    return false;
  }

  return isStringArray(value.user_ids);
}

async function parseReactionMutationResponse(
  response: Response,
): Promise<Record<string, ReactionClientSummary>> {
  if (!response.ok) {
    throw new TimelineRequestError(
      httpErrorKey(response.status, "error.reaction"),
    );
  }

  const data: unknown = await response.json();
  if (!isReactionSummaryMap(data)) {
    throw new TimelineRequestError("error.invalidResponse");
  }

  return data;
}

export function receivedNewEvent(event: EventEntry): ReceivedNewEventAction {
  return { type: RECEIVED_NEW_EVENT, event };
}

export function receivedUpdatedEvent(
  event: EventEntry,
): ReceivedUpdatedEventAction {
  return { type: RECEIVED_UPDATED_EVENT, event };
}

function parseWebSocketPayload<TPayload, TAction extends EventFeedAction>(
  rawPayload: string,
  validate: (value: unknown) => value is TPayload,
  buildAction: (payload: TPayload) => TAction,
  labels: { invalid: string; parseFailure: string },
): TAction | null {
  try {
    const payload: unknown = JSON.parse(rawPayload);
    if (!validate(payload)) {
      console.error(labels.invalid, payload);
      return null;
    }
    return buildAction(payload);
  } catch (e) {
    console.error(labels.parseFailure, e);
    return null;
  }
}

function parseEventWebSocket<TAction extends EventFeedAction>(
  rawEvent: string,
  buildAction: (event: EventEntry) => TAction,
): TAction | null {
  return parseWebSocketPayload(rawEvent, isEventEntry, buildAction, {
    invalid: "Event Feed: invalid WebSocket event payload",
    parseFailure: "Event Feed: failed to parse WebSocket event",
  });
}

export function parseNewEventWebSocket(
  rawEvent: string,
): ReceivedNewEventAction | null {
  return parseEventWebSocket(rawEvent, receivedNewEvent);
}

export function parseUpdatedEventWebSocket(
  rawEvent: string,
): ReceivedUpdatedEventAction | null {
  return parseEventWebSocket(rawEvent, receivedUpdatedEvent);
}

export function clearNewEventFlag(eventId: string): ClearNewEventFlagAction {
  return { type: CLEAR_NEW_EVENT_FLAG, eventId };
}

export function clearUpdatedEventFlag(
  eventId: string,
): ClearUpdatedEventFlagAction {
  return { type: CLEAR_UPDATED_EVENT_FLAG, eventId };
}

export function receivedUnreadEvents(
  events: EventEntry[],
): ReceivedUnreadEventsAction {
  return { type: RECEIVED_UNREAD_EVENTS, events };
}

export function markEventsRead(
  teamId: string,
  eventIds: string[],
  seenAt?: Record<string, number>,
): MarkEventsReadAction {
  return { type: MARK_EVENTS_READ, teamId, eventIds, seenAt };
}

export function markVisibleEventsRead(
  teamId: string,
  channelId: string,
  eventIds: string[],
  seenAt?: Record<string, number>,
): EventFeedThunk<Promise<void>> {
  return async (dispatch: EventFeedDispatch, getState?: () => GlobalState) => {
    if (!teamId) return;
    const viewer = () => getState && getPluginState(getState())?.currentUserId;
    const actor = viewer();
    function checkViewer() {
      if (viewer() !== actor)
        throw new DOMException("Timeline user changed", "AbortError");
    }
    // The read API accepts at most 100 IDs per call, even when several pages are visible.
    const saveBatch = async (offset: number): Promise<void> => {
      if (offset >= eventIds.length) return;
      checkViewer();
      const batch = eventIds.slice(offset, offset + 100);
      const revisions =
        seenAt && Object.fromEntries(batch.map((id) => [id, seenAt[id]]));
      const response = await fetch(pluginURL("/api/v1/events/read"), {
        method: "POST",
        headers: {
          ...pluginMutationHeaders(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          team_id: teamId,
          channel_id: channelId || undefined,
          event_ids: batch,
          seen_at: revisions,
        }),
      });
      if (!response.ok) throw new Error("Failed to mark events read");
      await parseTimelineReadStateResponse(response);
      checkViewer();
      dispatch(markEventsRead(teamId, batch, revisions));
      await saveBatch(offset + batch.length);
    };
    await saveBatch(0);
  };
}

type ReactionMap = Record<string, ReactionClientSummary>;

// PUT/DELETE responses are full event snapshots; serialize writes to the same event
// in click order. Different events and separate client windows remain independent.
const reactionWrites = new Map<string, Promise<ReactionMap>>();

function changeReaction(eventId: string, icon: string, add: boolean) {
  return (
    dispatch: EventFeedDispatch,
    getState?: () => GlobalState,
  ): Promise<ReactionMap> => {
    const currentPlugin = () => getState && getPluginState(getState());
    const actor = currentPlugin()?.currentUserId;
    const run = async () => {
      if (actor !== currentPlugin()?.currentUserId)
        throw new DOMException("Timeline user changed", "AbortError");
      const row = () =>
        currentPlugin()?.events.find((event) => event.id === eventId);
      const before = row()?.client_reactions?.[icon];
      const optimistic = !getState || Boolean(before?.self) !== add;
      if (optimistic)
        dispatch({
          type: OPTIMISTIC_REACTION,
          eventId,
          icon,
          optimisticAction: add ? "add" : "remove",
        });
      const local = row()?.client_reactions?.[icon];

      // Reconcile only the targeted icon; other reactions, or a more recent
      // authoritative update to this icon, may have arrived over the socket.
      function reconcile(summary: ReactionClientSummary | undefined) {
        const current = row();
        if (
          !current ||
          actor !== currentPlugin()?.currentUserId ||
          current.client_reactions?.[icon] !== local
        )
          return;
        const reactions = { ...current.client_reactions };
        if (summary) reactions[icon] = summary;
        else delete reactions[icon];
        dispatch(receivedEventReactions(eventId, reactions));
      }
      try {
        const response = await fetch(
          pluginURL(
            `/api/v1/events/${encodeURIComponent(eventId)}/reactions/${encodeURIComponent(icon)}`,
          ),
          {
            method: add ? "PUT" : "DELETE",
            headers: pluginMutationHeaders(),
          },
        );
        const reactions = await parseReactionMutationResponse(response);
        if (getState) reconcile(reactions[icon]);
        else dispatch(receivedEventReactions(eventId, reactions));
        return reactions;
      } catch (error) {
        if (getState) reconcile(before);
        else
          dispatch({
            type: OPTIMISTIC_REACTION,
            eventId,
            icon,
            optimisticAction: add ? "remove" : "add",
          });
        throw error;
      }
    };
    const previous = reactionWrites.get(eventId);
    const current = previous ? previous.then(run, run) : run();
    reactionWrites.set(eventId, current);
    return current.finally(() => {
      if (reactionWrites.get(eventId) === current)
        reactionWrites.delete(eventId);
    });
  };
}

export function addReaction(eventId: string, icon: string) {
  return changeReaction(eventId, icon, true);
}

export function removeReaction(eventId: string, icon: string) {
  return changeReaction(eventId, icon, false);
}

export function fetchReactionUsers(
  eventId: string,
  icon: string,
): Promise<string[]> {
  return fetch(
    pluginURL(
      `/api/v1/events/${encodeURIComponent(eventId)}/reactions/${encodeURIComponent(icon)}`,
    ),
    { headers: { "X-Requested-With": "XMLHttpRequest" } },
  )
    .then((r) => {
      if (!r.ok) {
        throw new Error("Failed to fetch reaction users");
      }
      return r.json();
    })
    .then((data: unknown) => {
      if (!isReactionUsersResponse(data)) {
        throw new Error("Invalid reaction users response");
      }
      return data.user_ids;
    });
}

export function receivedReactionUpdated(
  payload: ReactionUpdatedPayload,
): ReactionUpdatedAction {
  return {
    type: RECEIVED_REACTION_UPDATED,
    eventId: payload.event_id,
    icon: payload.icon,
    count: payload.count,
    userIds: payload.user_ids,
  };
}

export function receivedEventReactions(
  eventId: string,
  reactions: Record<string, ReactionClientSummary>,
): ReceivedEventReactionsAction {
  return {
    type: RECEIVED_EVENT_REACTIONS,
    eventId,
    reactions,
  };
}

export function parseReactionWebSocket(
  rawPayload: string,
): ReactionUpdatedAction | null {
  return parseWebSocketPayload(
    rawPayload,
    isReactionUpdatedPayload,
    receivedReactionUpdated,
    {
      invalid: "Event Feed: invalid reaction WebSocket payload",
      parseFailure: "Event Feed: failed to parse reaction WebSocket payload",
    },
  );
}

export function clearEvents(): ClearEventsAction {
  return { type: CLEAR_EVENTS };
}

export function setCurrentUserId(userId: string): SetCurrentUserIdAction {
  return { type: SET_CURRENT_USER_ID, currentUserId: userId };
}

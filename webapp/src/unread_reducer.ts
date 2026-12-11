import {
  type EventFeedAction,
  MARK_EVENTS_READ,
  RECEIVED_CONTEXT_UNREAD_EVENTS,
  RECEIVED_EVENTS,
  RECEIVED_UNREAD_EVENTS,
  REMOVED_EVENT,
} from "./actions";
import { getTimelineContextKey } from "./selectors";
import type { EventEntry, TimelineUnreadState } from "./types/timeline";

function reconcile(
  state: TimelineUnreadState,
  teamId: string,
  events: EventEntry[],
  unreadIds: Set<string>,
): TimelineUnreadState {
  // A filtered or paginated response only settles the rows it actually contains.
  const next = { ...state };
  const obsolete = new Set<string>();
  const page = new Map(events.map((event) => [event.id, event.timestamp]));
  for (const [key, ids] of Object.entries(state)) {
    if (!key.startsWith(`${teamId}:`)) continue;
    const bucket = { ...ids };
    for (const [id, revision] of Object.entries(ids)) {
      const fetched = page.get(id);
      if (fetched === undefined) continue;
      if (fetched >= revision) delete bucket[id];
      else obsolete.add(id);
    }
    if (Object.keys(bucket).length) next[key] = bucket;
    else delete next[key];
  }
  for (const event of events) {
    if (!unreadIds.has(event.id) || obsolete.has(event.id)) continue;
    for (const channel of event.channels?.length ? event.channels : [""]) {
      const key = getTimelineContextKey(teamId, channel);
      const bucket = next[key] ?? {};
      // Copy once per bucket per action, including buckets outside the old state.
      if (next[key] === undefined || next[key] === state[key])
        next[key] = { ...bucket };
      next[key][event.id] = Math.max(bucket[event.id] ?? 0, event.timestamp);
    }
  }
  return next;
}

export function unreadEventIdsByContext(
  state: TimelineUnreadState = {},
  action: EventFeedAction,
): TimelineUnreadState {
  switch (action.type) {
    case RECEIVED_EVENTS:
      return action.teamId
        ? reconcile(
            state,
            action.teamId,
            action.events,
            new Set(action.unreadEventIds),
          )
        : state;
    case RECEIVED_CONTEXT_UNREAD_EVENTS:
      return reconcile(
        state,
        action.teamId,
        action.visibleEvents,
        new Set(action.unreadEventIds),
      );
    case RECEIVED_UNREAD_EVENTS: {
      let next = state;
      for (const event of action.events)
        next = reconcile(next, event.team_id, [event], new Set([event.id]));
      return next;
    }
    case REMOVED_EVENT: {
      const key = getTimelineContextKey(action.teamId, action.channelId);
      if (!state[key] || !(action.eventId in state[key])) return state;
      const bucket = { ...state[key] };
      delete bucket[action.eventId];
      const next = { ...state, [key]: bucket };
      if (!Object.keys(bucket).length) delete next[key];
      return next;
    }
    case MARK_EVENTS_READ: {
      const next = { ...state };
      for (const [key, bucket] of Object.entries(state)) {
        if (!key.startsWith(`${action.teamId}:`)) continue;
        const updated = { ...bucket };
        for (const id of action.eventIds) {
          if (!action.seenAt || (action.seenAt[id] ?? 0) >= bucket[id])
            delete updated[id];
        }
        if (Object.keys(updated).length) next[key] = updated;
        else delete next[key];
      }
      return next;
    }
    default:
      return state;
  }
}

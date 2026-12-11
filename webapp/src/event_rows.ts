import type { EventFeedAction } from "./actions";
import {
  CLEAR_EVENTS,
  OPTIMISTIC_REACTION,
  RECEIVED_EVENT_REACTIONS,
  RECEIVED_EVENTS,
  RECEIVED_NEW_EVENT,
  RECEIVED_REACTION_UPDATED,
  RECEIVED_UPDATED_EVENT,
} from "./actions";
import type { EventEntry } from "./types/timeline";

export function events(
  state: EventEntry[] = [],
  action: EventFeedAction,
): EventEntry[] {
  switch (action.type) {
    case RECEIVED_EVENTS:
      if (action.append) {
        const loaded = new Set(state.map((event) => event.id));
        return [
          ...state,
          ...action.events.filter((event) => !loaded.has(event.id)),
        ];
      }
      return action.events;
    case RECEIVED_NEW_EVENT:
      return [action.event, ...state];
    case RECEIVED_UPDATED_EVENT: {
      const existing = state.find((e) => e.id === action.event.id);
      // Broadcast summaries are shared by all users. Only a personalized list
      // or reaction notification knows whether this viewer reacted.
      const summaries = action.event.client_reactions;
      const updated = {
        ...action.event,
        client_reactions: summaries
          ? Object.fromEntries(
              Object.entries(summaries).map(([icon, summary]) => [
                icon,
                {
                  ...summary,
                  self:
                    existing?.client_reactions?.[icon]?.self ?? summary.self,
                },
              ]),
            )
          : existing?.client_reactions,
      };
      const filtered = state.filter((e) => e.id !== updated.id);
      return [updated, ...filtered];
    }
    case RECEIVED_REACTION_UPDATED: {
      const { eventId, icon, count, userIds } = action;
      const userIdSet = new Set(userIds);
      return state.map((ev) => {
        if (ev.id !== eventId || !icon) return ev;
        const reactions = { ...(ev.client_reactions || {}) };
        if (count === 0) {
          delete reactions[icon];
        } else {
          const recentCount = Math.min(userIds.length, 3);
          reactions[icon] = {
            count,
            self: userIdSet.has(action.currentUserId ?? ""),
            recent_users: userIds.slice(-recentCount),
          };
        }
        return {
          ...ev,
          client_reactions:
            Object.keys(reactions).length > 0 ? reactions : undefined,
        };
      });
    }
    case RECEIVED_EVENT_REACTIONS: {
      return state.map((ev) => {
        if (ev.id !== action.eventId) return ev;
        return {
          ...ev,
          client_reactions:
            Object.keys(action.reactions).length > 0
              ? action.reactions
              : undefined,
        };
      });
    }
    case OPTIMISTIC_REACTION: {
      const { eventId, icon, optimisticAction } = action;
      return state.map((ev) => {
        if (ev.id !== eventId || !icon) return ev;
        const reactions = { ...(ev.client_reactions || {}) };
        const existing = reactions[icon] || {
          count: 0,
          self: false,
          recent_users: [],
        };
        if (optimisticAction === "add") {
          reactions[icon] = {
            ...existing,
            count: existing.count + 1,
            self: true,
          };
        } else if (optimisticAction === "remove") {
          const newCount = Math.max(0, existing.count - 1);
          if (newCount === 0) {
            delete reactions[icon];
          } else {
            reactions[icon] = {
              ...existing,
              count: newCount,
              self: false,
            };
          }
        }
        return {
          ...ev,
          client_reactions:
            Object.keys(reactions).length > 0 ? reactions : undefined,
        };
      });
    }
    case CLEAR_EVENTS:
      return [];
    default:
      return state;
  }
}

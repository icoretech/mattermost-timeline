import type { EventFeedAction } from "./actions";
import {
  CLEAR_EVENTS,
  CLEAR_NEW_EVENT_FLAG,
  MARK_EVENTS_READ,
  OPTIMISTIC_REACTION,
  RECEIVED_CONTEXT_UNREAD_EVENTS,
  RECEIVED_EVENT_REACTIONS,
  RECEIVED_EVENTS,
  RECEIVED_NEW_EVENT,
  RECEIVED_UNREAD_EVENTS,
  RECEIVED_UPDATED_EVENT,
  removedEvent,
  SET_ERROR,
  SET_LOADING,
} from "./actions";
import reducer from "./reducer";
import type { EventEntry, EventFeedState } from "./types/timeline";

function makeEvent(overrides: Partial<EventEntry> = {}): EventEntry {
  return {
    id: "e1",
    team_id: "t1",
    timestamp: 1000,
    title: "Test",
    event_type: "info",
    ...overrides,
  };
}

describe("reducer", () => {
  const initial = reducer(undefined, {
    type: "@@INIT",
  } as unknown as EventFeedAction);

  it("returns initial state", () => {
    expect(initial).toEqual({
      events: [],
      isLoading: false,
      error: null,
      total: 0,
      newEventIds: [],
      updatedEventIds: [],
      websocketRevision: 0,
      reconnectRevision: 0,
      readRevision: 0,
      unreadEventIdsByContext: {},
      timelineOrder: "oldest_first",
      enableReactions: true,
      currentUserId: "",
      viewTeamId: "",
      viewChannelId: "",
    });
  });

  it("preserves unread IDs from the previously loaded plugin on a live upgrade", () => {
    const previous = {
      ...initial,
      readRevision: undefined,
      reconnectRevision: undefined,
      unreadEventIdsByContext: { "t1:c1": ["e1", "e2"] },
    } as unknown as EventFeedState;
    const updated = reducer(previous, {
      type: MARK_EVENTS_READ,
      teamId: "t1",
      eventIds: ["e1"],
      seenAt: { e1: 1000 },
    });
    expect(updated.unreadEventIdsByContext).toEqual({ "t1:c1": { e2: 0 } });
  });

  it("tracks repeated websocket updates independently of fetches and animation flags", () => {
    const event = makeEvent();
    const created = reducer(initial, { type: RECEIVED_NEW_EVENT, event });
    const updated = reducer(created, { type: RECEIVED_UPDATED_EVENT, event });
    const updatedAgain = reducer(updated, {
      type: RECEIVED_UPDATED_EVENT,
      event,
    });

    expect(created.websocketRevision).toBe(1);
    expect(updated.websocketRevision).toBe(2);
    expect(updatedAgain.websocketRevision).toBe(3);
    expect(
      reducer(updatedAgain, { type: RECEIVED_EVENTS, events: [], total: 0 })
        .websocketRevision,
    ).toBe(3);
    expect(
      reducer(updatedAgain, { type: CLEAR_NEW_EVENT_FLAG, eventId: event.id })
        .websocketRevision,
    ).toBe(3);
  });

  describe("events", () => {
    it("replaces events on RECEIVED_EVENTS with append=false", () => {
      const action: EventFeedAction = {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" }), makeEvent({ id: "e2" })],
        total: 5,
        append: false,
      };
      const state = reducer(initial, action);
      expect(state.events).toHaveLength(2);
      expect(state.events[0].id).toBe("e1");
    });

    it("appends events on RECEIVED_EVENTS with append=true", () => {
      const existing = reducer(initial, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" })],
        total: 2,
        append: false,
      });
      const state = reducer(existing, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e2" })],
        total: 2,
        append: true,
      });
      expect(state.events).toHaveLength(2);
      expect(state.events[0].id).toBe("e1");
      expect(state.events[1].id).toBe("e2");
    });

    it("prepends new event on RECEIVED_NEW_EVENT", () => {
      const existing = reducer(initial, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" })],
        total: 1,
        append: false,
      });
      const state = reducer(existing, {
        type: RECEIVED_NEW_EVENT,
        event: makeEvent({ id: "e2" }),
      });
      expect(state.events[0].id).toBe("e2");
      expect(state.events[1].id).toBe("e1");
    });

    it("preserves reactions when an updated event payload omits them", () => {
      const existing = reducer(initial, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [
          makeEvent({
            id: "e1",
            title: "before",
            client_reactions: {
              eyes: {
                count: 1,
                self: true,
                recent_users: ["user-1"],
              },
            },
          }),
        ],
        total: 1,
        append: false,
      });

      const state = reducer(existing, {
        type: RECEIVED_UPDATED_EVENT,
        event: makeEvent({ id: "e1", title: "after" }),
      });

      expect(state.events[0].title).toBe("after");
      expect(state.events[0].client_reactions).toEqual({
        eyes: {
          count: 1,
          self: true,
          recent_users: ["user-1"],
        },
      });
    });

    it("deduplicates on RECEIVED_NEW_EVENT", () => {
      const existing = reducer(initial, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" })],
        total: 1,
        append: false,
      });
      const state = reducer(existing, {
        type: RECEIVED_NEW_EVENT,
        event: makeEvent({ id: "e1" }),
      });
      expect(state.events).toHaveLength(1);
      expect(state.total).toBe(1);
      expect(state.newEventIds).toEqual([]);
    });
  });

  describe("unreadEventIdsByContext", () => {
    it("stores current-context unread ids from RECEIVED_EVENTS", () => {
      const state = reducer(initial, {
        type: RECEIVED_EVENTS,
        events: [makeEvent({ id: "e1" }), makeEvent({ id: "e2" })],
        total: 2,
        teamId: "t1",
        channelId: "c1",
        unreadEventIds: ["e2", "e2"],
      });

      expect(state.unreadEventIdsByContext).toEqual({
        "t1:_global": { e2: 1000 },
      });
    });

    it("reconciles context unread refresh without setting error state", () => {
      const existing = reducer(initial, {
        type: RECEIVED_UNREAD_EVENTS,
        events: [
          makeEvent({ id: "e1", channels: ["c1"] }),
          makeEvent({ id: "e2", channels: ["c2"] }),
        ],
      });

      const state = reducer(existing, {
        type: RECEIVED_CONTEXT_UNREAD_EVENTS,
        teamId: "t1",
        channelId: "c1",
        visibleEvents: [
          makeEvent({ id: "e1", channels: ["c1"] }),
          makeEvent({ id: "e3", channels: ["c1"] }),
        ],
        unreadEventIds: ["e3"],
      });

      expect(state.error).toBeNull();
      expect(state.unreadEventIdsByContext).toEqual({
        "t1:c1": { e3: 1000 },
        "t1:c2": { e2: 1000 },
      });
    });

    it("routes websocket unread events by event context", () => {
      const state = reducer(initial, {
        type: RECEIVED_UNREAD_EVENTS,
        events: [
          makeEvent({ id: "channel-b", channels: ["b"] }),
          makeEvent({ id: "team-wide", channels: [] }),
          makeEvent({ id: "multi", channels: ["a", "b"] }),
        ],
      });

      expect(state.unreadEventIdsByContext).toEqual({
        "t1:b": { "channel-b": 1000, multi: 1000 },
        "t1:_global": { "team-wide": 1000 },
        "t1:a": { multi: 1000 },
      });
    });

    it("clears read ids from every bucket for the team", () => {
      const existing = reducer(initial, {
        type: RECEIVED_UNREAD_EVENTS,
        events: [
          makeEvent({ id: "multi", channels: ["a", "b"] }),
          makeEvent({ id: "other-team", team_id: "t2", channels: ["a"] }),
        ],
      });

      const state = reducer(existing, {
        type: MARK_EVENTS_READ,
        teamId: "t1",
        eventIds: ["multi"],
      });

      expect(state.unreadEventIdsByContext).toEqual({
        "t2:a": { "other-team": 1000 },
      });
    });
  });

  it("keeps live rows scoped and removes only the audience that lost access", () => {
    const event = makeEvent({ channels: ["c1", "c2"] });
    const feed = reducer(initial, {
      type: RECEIVED_EVENTS,
      events: [event],
      total: 1,
      teamId: "t1",
      channelId: "c1",
      unreadEventIds: [event.id],
    });
    const unrelated = reducer(feed, {
      type: RECEIVED_NEW_EVENT,
      event: makeEvent({ id: "other", channels: ["c3"] }),
    });
    expect(unrelated.events).toBe(feed.events);
    expect(unrelated.total).toBe(feed.total);
    const removed = reducer(unrelated, removedEvent("t1", event.id, "c1"));
    expect(removed.events).toEqual([]);
    expect(removed.unreadEventIdsByContext).toEqual({ "t1:c2": { e1: 1000 } });
    expect(removed.total).toBe(0);
  });

  it("keeps the viewer's reaction when a shared update reports self=false", () => {
    const row = makeEvent({
      client_reactions: {
        eyes: { count: 5, self: true, recent_users: ["a", "b", "c"] },
      },
    });
    const state = reducer(initial, {
      type: RECEIVED_EVENTS,
      events: [row],
      total: 1,
      teamId: "t1",
    });
    const edited = reducer(state, {
      type: RECEIVED_UPDATED_EVENT,
      event: {
        ...row,
        title: "new",
        client_reactions: {
          eyes: { count: 6, self: false, recent_users: ["b", "c", "d"] },
        },
      },
    });
    expect(edited.events[0].client_reactions?.eyes).toEqual({
      count: 6,
      self: true,
      recent_users: ["b", "c", "d"],
    });
  });

  it("preserves newer unread updates across old page responses and read acknowledgements", () => {
    const event = makeEvent({ id: "changed", channels: ["c1"] });
    const live = reducer(initial, {
      type: RECEIVED_UNREAD_EVENTS,
      events: [event, makeEvent({ id: "older-page", channels: ["c1"] })],
    });
    const stale = reducer(live, {
      type: RECEIVED_CONTEXT_UNREAD_EVENTS,
      teamId: "t1",
      channelId: "c1",
      visibleEvents: [{ ...event, timestamp: 990 }],
      unreadEventIds: [],
    });
    const ack = reducer(stale, {
      type: MARK_EVENTS_READ,
      teamId: "t1",
      eventIds: ["changed"],
      seenAt: { changed: 990 },
    });
    expect(ack.unreadEventIdsByContext).toEqual({
      "t1:c1": { changed: 1000, "older-page": 1000 },
    });
  });

  it("does not restore prior channel membership from an older unread response", () => {
    const live = reducer(initial, {
      type: RECEIVED_UNREAD_EVENTS,
      events: [makeEvent({ channels: ["new"] })],
    });
    const old = reducer(live, {
      type: RECEIVED_CONTEXT_UNREAD_EVENTS,
      teamId: "t1",
      channelId: "old",
      visibleEvents: [makeEvent({ timestamp: 990, channels: ["old"] })],
      unreadEventIds: ["e1"],
    });
    expect(old.unreadEventIdsByContext).toEqual({ "t1:new": { e1: 1000 } });
  });

  describe("isLoading", () => {
    it("sets loading on SET_LOADING", () => {
      const state = reducer(initial, { type: SET_LOADING, loading: true });
      expect(state.isLoading).toBe(true);
    });

    it("clears loading on SET_LOADING false", () => {
      const loading = reducer(initial, { type: SET_LOADING, loading: true });
      const state = reducer(loading, { type: SET_LOADING, loading: false });
      expect(state.isLoading).toBe(false);
    });
  });

  describe("total", () => {
    it("updates on RECEIVED_EVENTS", () => {
      const state = reducer(initial, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [],
        total: 42,
        append: false,
      });
      expect(state.total).toBe(42);
    });

    it("increments on RECEIVED_NEW_EVENT", () => {
      const state = reducer(
        { ...initial, viewTeamId: "t1" },
        {
          type: RECEIVED_NEW_EVENT,
          event: makeEvent(),
        },
      );
      expect(state.total).toBe(1);
    });
  });

  describe("newEventIds", () => {
    it("tracks new event ids", () => {
      const state = reducer(
        { ...initial, viewTeamId: "t1" },
        {
          type: RECEIVED_NEW_EVENT,
          event: makeEvent({ id: "e1" }),
        },
      );
      expect(state.newEventIds).toContain("e1");
    });

    it("clears event id on CLEAR_NEW_EVENT_FLAG", () => {
      const withNew = reducer(
        { ...initial, viewTeamId: "t1" },
        {
          type: RECEIVED_NEW_EVENT,
          event: makeEvent({ id: "e1" }),
        },
      );
      const state = reducer(withNew, {
        type: CLEAR_NEW_EVENT_FLAG,
        eventId: "e1",
      });
      expect(state.newEventIds).not.toContain("e1");
    });
  });

  describe("error", () => {
    it("sets error on SET_ERROR", () => {
      const state = reducer(initial, { type: SET_ERROR, error: "fail" });
      expect(state.error).toBe("fail");
    });

    it("clears error on RECEIVED_EVENTS", () => {
      const withError = reducer(initial, { type: SET_ERROR, error: "fail" });
      const state = reducer(withError, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [],
        total: 0,
        append: false,
      });
      expect(state.error).toBeNull();
    });
  });

  describe("CLEAR_EVENTS", () => {
    it("resets events, total, and error", () => {
      const stateWithEvents = reducer(undefined, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "1" })],
        total: 1,
        timelineOrder: "oldest_first",
        enableReactions: true,
      } as EventFeedAction);
      const cleared = reducer(stateWithEvents, {
        type: CLEAR_EVENTS,
      } as unknown as EventFeedAction);
      expect(cleared.events).toEqual([]);
      expect(cleared.total).toBe(0);
      expect(cleared.error).toBeNull();
    });
  });

  describe("OPTIMISTIC_REACTION", () => {
    it("optimistically adds a reaction", () => {
      const stateWithEvent = reducer(undefined, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" })],
        total: 1,
        append: false,
      } as EventFeedAction);
      const state = reducer(stateWithEvent, {
        type: OPTIMISTIC_REACTION,
        eventId: "e1",
        icon: "eyes",
        optimisticAction: "add",
      } as unknown as EventFeedAction);
      expect(state.events[0].client_reactions?.eyes?.count).toBe(1);
      expect(state.events[0].client_reactions?.eyes?.self).toBe(true);
    });

    it("optimistically removes a reaction", () => {
      const stateWithEvent = reducer(undefined, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [
          {
            ...makeEvent({ id: "e1" }),
            client_reactions: {
              eyes: { count: 2, self: true, recent_users: ["u1", "u2"] },
            },
          },
        ],
        total: 1,
        append: false,
      } as EventFeedAction);
      const state = reducer(stateWithEvent, {
        type: OPTIMISTIC_REACTION,
        eventId: "e1",
        icon: "eyes",
        optimisticAction: "remove",
      } as unknown as EventFeedAction);
      expect(state.events[0].client_reactions?.eyes?.count).toBe(1);
      expect(state.events[0].client_reactions?.eyes?.self).toBe(false);
    });
  });

  describe("RECEIVED_EVENT_REACTIONS", () => {
    it("applies the canonical reaction map from a mutation response", () => {
      const stateWithEvent = reducer(undefined, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [makeEvent({ id: "e1" })],
        total: 1,
        append: false,
      } as EventFeedAction);

      const state = reducer(stateWithEvent, {
        type: RECEIVED_EVENT_REACTIONS,
        eventId: "e1",
        reactions: {
          eyes: { count: 2, self: true, recent_users: ["u1", "u2"] },
        },
      } as EventFeedAction);

      expect(state.events[0].client_reactions).toEqual({
        eyes: { count: 2, self: true, recent_users: ["u1", "u2"] },
      });
    });

    it("clears reactions when the mutation response is empty", () => {
      const stateWithEvent = reducer(undefined, {
        type: RECEIVED_EVENTS,
        teamId: "t1",
        events: [
          makeEvent({
            id: "e1",
            client_reactions: {
              eyes: { count: 1, self: true, recent_users: ["u1"] },
            },
          }),
        ],
        total: 1,
        append: false,
      } as EventFeedAction);

      const state = reducer(stateWithEvent, {
        type: RECEIVED_EVENT_REACTIONS,
        eventId: "e1",
        reactions: {},
      } as EventFeedAction);

      expect(state.events[0].client_reactions).toBeUndefined();
    });
  });
});

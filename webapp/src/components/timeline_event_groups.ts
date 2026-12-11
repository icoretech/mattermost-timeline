import { useEffect, useMemo, useState } from "react";
import { useMessages } from "../i18n";

import type { EventEntry } from "../types/timeline";

import { isTimelineEventActive } from "./timeline_entry_helpers";

export type TimelineEventGroup = {
  id: "events" | "active" | "history";
  label: string;
  events: EventEntry[];
};

export function useTimelineEventGroups(
  events: EventEntry[],
  isOldestFirst: boolean,
): {
  groupedEvents: TimelineEventGroup[];
  renderedEvents: EventEntry[];
  expiryRevision: number;
} {
  const { t } = useMessages();
  const [clock, setClock] = useState(() => ({ now: Date.now(), revision: 0 }));
  const nextExpiry = useMemo(
    () =>
      events.reduce(
        (next, event) =>
          event.expires_at && event.expires_at > clock.now
            ? Math.min(next, event.expires_at)
            : next,
        Infinity,
      ),
    [events, clock.now],
  );

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      // Browser timers cannot represent delays longer than a signed 32-bit integer.
      const delay = Math.min(
        2_147_483_647,
        Math.max(0, nextExpiry - Date.now()),
      );
      timer = setTimeout(() => {
        const now = Date.now();
        if (now < nextExpiry) schedule();
        else setClock((previous) => ({ now, revision: previous.revision + 1 }));
      }, delay);
    }
    schedule();
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  const displayEvents = useMemo(
    () => (isOldestFirst ? [...events].reverse() : events),
    [events, isOldestFirst],
  );

  const groupedEvents = useMemo<TimelineEventGroup[]>(() => {
    const activeEvents = displayEvents.filter((event) =>
      isTimelineEventActive(event, clock.now),
    );
    const activeIds = new Set(activeEvents.map((event) => event.id));
    const historyEvents = displayEvents.filter(
      (event) => !activeIds.has(event.id),
    );
    if (activeEvents.length === 0 || historyEvents.length === 0) {
      return [{ id: "events", label: "", events: displayEvents }];
    }
    return [
      { id: "active", label: t("timeline.active"), events: activeEvents },
      { id: "history", label: t("timeline.history"), events: historyEvents },
    ];
  }, [displayEvents, t, clock.now]);

  const renderedEvents = useMemo(
    () => groupedEvents.flatMap((group) => group.events),
    [groupedEvents],
  );

  return { groupedEvents, renderedEvents, expiryRevision: clock.revision };
}

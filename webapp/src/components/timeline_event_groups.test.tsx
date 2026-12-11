import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { withIntl } from "../test_utils";
import type { EventEntry } from "../types/timeline";
import { useTimelineEventGroups } from "./timeline_event_groups";

function Headings({ events }: { events: EventEntry[] }) {
  const { groupedEvents } = useTimelineEventGroups(events, false);
  return (
    <>
      {groupedEvents.map((group) => (
        <section key={group.id} aria-label={group.id}>
          {group.events.map((e) => e.title).join(", ")}
        </section>
      ))}
    </>
  );
}

it("moves an expiring incident into history without a webhook or user interaction", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const now = Date.UTC(2026, 0, 1);
  vi.setSystemTime(now);
  const event: EventEntry = {
    id: "incident",
    team_id: "team",
    title: "Incident",
    event_type: "incident",
    timestamp: now,
    status: "open",
    expires_at: now + 100,
  };
  const events = [
    event,
    { ...event, id: "pinned", title: "Pinned", pinned: true },
    { ...event, id: "old", title: "Old", status: "closed" as const },
  ];
  const container = document.createElement("div"),
    root = createRoot(container);
  try {
    await act(async () => root.render(withIntl(<Headings events={events} />)));
    expect(container.querySelector("[aria-label=active]")?.textContent).toBe(
      "Incident, Pinned",
    );
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(container.querySelector("[aria-label=active]")?.textContent).toBe(
      "Pinned",
    );
    expect(container.querySelector("[aria-label=history]")?.textContent).toBe(
      "Incident, Old",
    );
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

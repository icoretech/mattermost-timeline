import type { MutableRefObject } from "react";
import { useEffect, useRef } from "react";
import { type EventFeedThunk, markVisibleEventsRead } from "../actions";
import { canMessageTimelineParent } from "../popout";
import type { EventEntry } from "../types/timeline";

type TimelineReadTrackingDispatch = (
  thunk: EventFeedThunk<unknown>,
) => Promise<unknown> | unknown;

type TimelineReadTrackingArgs = {
  currentChannelId: string;
  currentTeamId: string;
  currentUnreadEventIds: string[];
  dispatch: TimelineReadTrackingDispatch;
  error: string | null;
  isLoading: boolean;
  markPopoutContextRead: string;
  readMarkedSignatureRef: MutableRefObject<string>;
  renderedEvents: EventEntry[];
  viewChannelId: string;
  viewTeamId: string;
};

export function useTimelineReadTracking({
  currentChannelId,
  currentTeamId,
  currentUnreadEventIds,
  dispatch,
  error,
  isLoading,
  markPopoutContextRead,
  readMarkedSignatureRef,
  renderedEvents,
  viewChannelId,
  viewTeamId,
}: TimelineReadTrackingArgs) {
  const pending = useRef<Promise<void> | null>(null);
  useEffect(() => {
    const unreadIdSet = new Set(currentUnreadEventIds);
    const unreadEvents = renderedEvents.filter((event) =>
      unreadIdSet.has(event.id),
    );
    const eventIdsToMark = unreadEvents.map((event) => event.id);
    const seenAt = Object.fromEntries(
      unreadEvents.map((event) => [event.id, event.timestamp]),
    );
    const eventSignature = renderedEvents
      .map((event) => `${event.id}:${event.timestamp}`)
      .join("|");
    const markSignature = `${viewTeamId}:${viewChannelId}:${eventSignature}:${eventIdsToMark.join(",")}`;

    if (
      !viewTeamId ||
      viewTeamId !== currentTeamId ||
      viewChannelId !== (currentChannelId || "") ||
      isLoading ||
      error ||
      eventIdsToMark.length === 0 ||
      readMarkedSignatureRef.current === markSignature
    ) {
      return;
    }

    readMarkedSignatureRef.current = markSignature;
    const saving = Promise.resolve(
      dispatch(
        markVisibleEventsRead(
          viewTeamId,
          viewChannelId,
          eventIdsToMark,
          seenAt,
        ),
      ),
    )
      .then(() => {
        if (canMessageTimelineParent()) {
          window.WebappUtils?.popouts?.sendToParent(markPopoutContextRead, {
            teamId: viewTeamId,
            eventIds: eventIdsToMark,
            seenAt,
          });
        }
      })
      .catch((markReadError: unknown) => {
        if (readMarkedSignatureRef.current === markSignature)
          readMarkedSignatureRef.current = "";
        if (
          !(
            markReadError instanceof DOMException &&
            markReadError.name === "AbortError"
          )
        )
          console.error(
            "Event Feed: failed to mark events read",
            markReadError,
          );
      });
    pending.current = saving;
    void saving.finally(() => {
      if (pending.current === saving) pending.current = null;
    });
  }, [
    dispatch,
    renderedEvents,
    currentUnreadEventIds,
    viewTeamId,
    viewChannelId,
    currentTeamId,
    currentChannelId,
    isLoading,
    error,
    markPopoutContextRead,
    readMarkedSignatureRef,
  ]);
  return pending;
}

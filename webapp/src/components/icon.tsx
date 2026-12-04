import React from "react";
import { useSelector } from "react-redux";
import { useMessages } from "../i18n";
import { getHasCurrentTimelineUnread } from "../selectors";
import { TimelineSignalIcon } from "./timeline_signal_icon";

const Icon = () => {
  const { t } = useMessages();
  const hasUnread = useSelector(getHasCurrentTimelineUnread);
  return (
    <TimelineSignalIcon
      size={16}
      label={t(hasUnread ? "chrome.unread" : "chrome.title")}
    >
      {hasUnread && (
        <circle
          cx="19"
          cy="5"
          r="4"
          fill="var(--error-text, #d24b4e)"
          stroke="var(--center-channel-bg, #fff)"
          strokeWidth="2"
        />
      )}
    </TimelineSignalIcon>
  );
};

export default Icon;

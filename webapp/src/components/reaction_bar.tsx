import { SmilePlus, X } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useMessages } from "../i18n";
import type { ReactionClientSummary, TimelineUser } from "../types/timeline";
import ReactionPill from "./reaction_pill";
import { REACTION_MESSAGE_KEYS, REACTIONS } from "./reactions";

interface Props {
  reactions?: Record<string, ReactionClientSummary>;
  onAddReaction: (icon: string) => void;
  onRemoveReaction: (icon: string) => void;
  onFetchUsers: (icon: string) => Promise<string[]>;
  getUser: (userId: string) => TimelineUser | undefined;
}

export default function ReactionBar({
  reactions,
  onAddReaction,
  onRemoveReaction,
  onFetchUsers,
  getUser,
}: Props) {
  const { t } = useMessages();
  const [pickerOpen, setPickerOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const toggleReaction = useCallback(
    (icon: string) => {
      const existing = reactions?.[icon];
      if (existing?.self) {
        onRemoveReaction(icon);
      } else {
        onAddReaction(icon);
      }
    },
    [reactions, onAddReaction, onRemoveReaction],
  );

  const handlePickerSelect = useCallback(
    (icon: string) => {
      setPickerOpen(false);
      toggleRef.current?.focus();
      toggleReaction(icon);
    },
    [toggleReaction],
  );

  useEffect(() => {
    if (!pickerOpen) return;
    const closeOutside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !barRef.current?.contains(event.target)
      )
        setPickerOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("mousedown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [pickerOpen]);

  const closeOnEscape = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (pickerOpen && event.key === "Escape") {
      event.stopPropagation();
      setPickerOpen(false);
      toggleRef.current?.focus();
    }
  };

  const reactionEntries = reactions
    ? Object.entries(reactions).filter(([, s]) => s.count > 0)
    : [];

  return (
    <div className="reaction-bar" ref={barRef}>
      <button
        type="button"
        ref={toggleRef}
        onKeyDown={closeOnEscape}
        aria-expanded={pickerOpen}
        className={`reaction-bar__toggle ${pickerOpen ? "reaction-bar__toggle--active" : ""}`}
        onClick={() => setPickerOpen(!pickerOpen)}
        aria-label={t(pickerOpen ? "reaction.closePicker" : "reaction.add")}
        title={t(pickerOpen ? "reaction.close" : "reaction.add")}
      >
        {pickerOpen ? <X size={14} /> : <SmilePlus size={14} />}
      </button>
      <div
        aria-hidden={!pickerOpen}
        className={`reaction-bar__tray ${pickerOpen ? "reaction-bar__tray--open" : ""}`}
      >
        {REACTIONS.map(({ icon, Icon }) => (
          <button
            type="button"
            key={icon}
            className="reaction-bar__tray-btn"
            aria-label={t(REACTION_MESSAGE_KEYS[icon])}
            title={t(REACTION_MESSAGE_KEYS[icon])}
            aria-pressed={Boolean(reactions?.[icon]?.self)}
            onKeyDown={closeOnEscape}
            onClick={() => handlePickerSelect(icon)}
            tabIndex={pickerOpen ? 0 : -1}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      {reactionEntries.map(([icon, summary]) => (
        <ReactionPill
          key={icon}
          icon={icon}
          summary={summary}
          onToggle={toggleReaction}
          onFetchUsers={onFetchUsers}
          getUser={getUser}
        />
      ))}
    </div>
  );
}

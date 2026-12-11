import React, { useCallback, useEffect, useRef, useState } from "react";
import { useMessages } from "../i18n";
import type { ReactionClientSummary, TimelineUser } from "../types/timeline";
import { REACTION_ICON_BY_NAME, REACTION_MESSAGE_KEYS } from "./reactions";

const TOOLTIP_CACHE_TTL_MS = 30000;

function buildAvatarImageUrl(
  userId: string,
  lastPictureUpdate?: number,
): string {
  const baseUrl = `${(window.basename || "").replace(/\/$/, "")}/api/v4/users/${encodeURIComponent(userId)}/image`;
  return lastPictureUpdate ? `${baseUrl}?_=${lastPictureUpdate}` : baseUrl;
}

interface Props {
  icon: string;
  summary: ReactionClientSummary;
  onToggle: (icon: string) => void;
  onFetchUsers: (icon: string) => Promise<string[]>;
  getUser: (userId: string) => TimelineUser | undefined;
}

export default function ReactionPill({
  icon,
  summary,
  onToggle,
  onFetchUsers,
  getUser,
}: Props) {
  const { t } = useMessages();
  const [tooltipUsers, setTooltipUsers] = useState<string[] | null>(null);
  const [tooltipError, setTooltipError] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  const cacheUntil = useRef(0);
  const pendingRef = useRef(false);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      requestSeqRef.current++;
      pendingRef.current = false;
    };
  }, []);

  const handleClick = useCallback(() => {
    onToggle(icon);
  }, [icon, onToggle]);

  const showUsers = useCallback(async () => {
    setShowTooltip(true);
    if (pendingRef.current || Date.now() < cacheUntil.current) return;
    const seq = ++requestSeqRef.current;
    pendingRef.current = true;
    setTooltipError(false);
    try {
      const users = await onFetchUsers(icon);
      if (seq === requestSeqRef.current) {
        setTooltipUsers(users);
        cacheUntil.current = Date.now() + TOOLTIP_CACHE_TTL_MS;
      }
    } catch {
      if (seq === requestSeqRef.current) setTooltipError(true);
    } finally {
      if (seq === requestSeqRef.current) pendingRef.current = false;
    }
  }, [icon, onFetchUsers]);

  if (!Object.hasOwn(REACTION_ICON_BY_NAME, icon)) return null;
  const IconComponent = REACTION_ICON_BY_NAME[icon];

  const avatars = summary.recent_users.map((uid) => {
    const user = getUser(uid);
    const imageUrl = buildAvatarImageUrl(uid, user?.last_picture_update);
    return { uid, imageUrl, label: user?.username || uid };
  });

  const tooltipText = tooltipError
    ? t("reaction.usersError")
    : tooltipUsers
      ? tooltipUsers.map((uid) => getUser(uid)?.username || uid).join(", ")
      : t("reaction.loading");

  return (
    <button
      type="button"
      className={`reaction-pill ${summary.self ? "reaction-pill--active" : ""}`}
      aria-label={t("reaction.count", {
        label: t(REACTION_MESSAGE_KEYS[icon]),
        count: summary.count,
      })}
      aria-pressed={summary.self}
      onClick={handleClick}
      onMouseEnter={showUsers}
      onFocus={showUsers}
      onMouseLeave={(event) => {
        if (document.activeElement !== event.currentTarget)
          setShowTooltip(false);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.matches(":hover")) setShowTooltip(false);
      }}
      aria-description={showTooltip ? tooltipText : undefined}
      title={showTooltip ? tooltipText : undefined}
    >
      <IconComponent size={14} />
      <span className="reaction-pill__count">{summary.count}</span>
      {avatars.length > 0 && (
        <span className="reaction-pill__avatars">
          {avatars.map((a) => (
            <span key={a.uid} className="reaction-pill__avatar">
              <img
                src={a.imageUrl}
                alt={a.label}
                className="reaction-pill__avatar-img"
              />
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

import { Client4 } from "@mattermost/client";
import React, { useEffect, useState } from "react";
import { useMessages } from "../i18n";
import { isStringArray } from "../timeline_validation";
import type { LocalizedSettingProps } from "./localized_settings";

type Choice = { id: string; label: string };
const client = new Client4();
const empty: string[] = [];

function SavedChannel({
  channelId,
  remove,
  label,
}: {
  channelId: string;
  remove: () => void;
  label?: string;
}) {
  const { t } = useMessages();
  const [name, setName] = useState(channelId);
  useEffect(() => {
    if (label) return;
    let active = true;
    client.setUrl(window.basename || "");
    void client
      .searchAllChannels(channelId, {
        include_search_by_id: true,
        page: 0,
        per_page: 1,
      })
      .then(({ channels }) => {
        const channel = channels.find((item) => item.id === channelId);
        if (active && channel)
          setName(`${channel.team_display_name} / ${channel.display_name}`);
      })
      .catch(() => {
        /* Keep unavailable channels removable by ID. */
      });
    return () => {
      active = false;
    };
  }, [channelId, label]);
  return (
    <li>
      {label || name}{" "}
      <button
        type="button"
        className="btn btn-link"
        onClick={remove}
        aria-label={t("settings.AutoOpenChannels.remove", {
          channel: label || name,
        })}
      >
        {t("admin.remove")}
      </button>
    </li>
  );
}

export function AutoOpenChannelsSetting({
  id,
  value,
  disabled,
  onChange,
}: LocalizedSettingProps) {
  const { t, locale } = useMessages();
  const selected = isStringArray(value) ? value : empty;
  const selectedIds = new Set(selected);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{
    term: string;
    choices: Choice[];
    failed: boolean;
  }>();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const term = query.trim();
  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      client.setUrl(window.basename || "");
      try {
        const { channels } = await client.searchAllChannels(term, {
          page: 0,
          per_page: 20,
          signal: controller.signal,
        });
        if (!controller.signal.aborted)
          setResults({
            term,
            choices: channels
              .filter((c) => !c.delete_at && (c.type === "O" || c.type === "P"))
              .map((c) => ({
                id: c.id,
                label: `${c.team_display_name} / ${c.display_name}`,
              })),
            failed: false,
          });
      } catch {
        if (!controller.signal.aborted)
          setResults({ term, choices: [], failed: true });
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);
  const matches = term && results?.term === term ? results : undefined;
  return (
    <div className="timeline-localized-setting" lang={locale}>
      <fieldset disabled={disabled} className="timeline-auto-open-setting">
        <legend>{t("settings.AutoOpenChannels.label")}</legend>
        {selected.length > 0 && (
          <ul>
            {selected.map((channelId) => (
              <SavedChannel
                key={channelId}
                channelId={channelId}
                label={picked[channelId]}
                remove={() =>
                  onChange(
                    id,
                    selected.filter((existing) => existing !== channelId),
                  )
                }
              />
            ))}
          </ul>
        )}
        <label htmlFor={id}>{t("settings.AutoOpenChannels.search")}</label>
        <input
          id={id}
          type="search"
          className="form-control"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        {matches &&
          (matches.failed ? (
            <div role="alert">{t("settings.AutoOpenChannels.failed")}</div>
          ) : matches.choices.length === 0 ? (
            <div role="status">{t("settings.AutoOpenChannels.empty")}</div>
          ) : (
            <ul>
              {matches.choices.map((choice) => (
                <li key={choice.id}>
                  <button
                    className="btn btn-link"
                    disabled={selectedIds.has(choice.id)}
                    type="button"
                    onClick={() => {
                      onChange(id, [...selected, choice.id]);
                      setPicked({ ...picked, [choice.id]: choice.label });
                      setQuery("");
                    }}
                  >
                    {choice.label}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </fieldset>
    </div>
  );
}

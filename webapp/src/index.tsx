import type { GlobalState } from "@mattermost/types/store";
import React from "react";
import { FormattedMessage } from "react-intl";
import type { Reducer, Store } from "redux";
import {
  markEventsRead,
  parseNewEventWebSocket,
  parseReactionWebSocket,
  parseUpdatedEventWebSocket,
  RECONNECT,
  receivedUnreadEvents,
  removedEvent,
  setCurrentUserId,
} from "./actions";
import { watchChannelEntry } from "./channel_entry";
import { registerLocalizedAdminSettings } from "./components/admin_settings_registration";
import Icon from "./components/icon";
import RHSView from "./components/rhs_view";
import { TimelineTitle } from "./components/timeline_title";
import { getTranslations, messageDescriptor } from "./i18n";
import manifest from "./manifest";
import reducer from "./reducer";
import { isRecord, isStringArray } from "./timeline_validation";
import type { PluginRegistry } from "./types/mattermost-webapp";
import type {
  NewEventWebSocketMessage,
  ReactionUpdatedWebSocketMessage,
} from "./types/timeline";

const MARK_POPOUT_CONTEXT_READ = "TIMELINE_MARK_CONTEXT_READ";

type MarkPopoutContextReadPayload = {
  teamId: string;
  eventIds: string[];
  seenAt?: Record<string, number>;
};

function isMarkPopoutContextReadPayload(
  value: unknown,
): value is MarkPopoutContextReadPayload {
  if (
    !isRecord(value) ||
    typeof value.teamId !== "string" ||
    !value.teamId ||
    !isStringArray(value.eventIds)
  )
    return false;
  if (value.seenAt === undefined) return true;
  const ids = new Set(value.eventIds);
  return (
    isRecord(value.seenAt) &&
    Object.entries(value.seenAt).every(
      ([id, timestamp]) =>
        ids.has(id) &&
        typeof timestamp === "number" &&
        Number.isFinite(timestamp) &&
        timestamp > 0,
    )
  );
}

export default class Plugin {
  private stopWatching?: () => void;
  private stopWatchingUser?: () => void;
  private removeReconnectHandler?: () => void;

  public uninitialize() {
    this.stopWatching?.();
    this.stopWatchingUser?.();
    this.removeReconnectHandler?.();
  }

  public initialize(registry: PluginRegistry, store: Store<GlobalState>) {
    registry.registerTranslations(getTranslations);
    registry.registerReducer(reducer as Reducer);
    registerLocalizedAdminSettings(registry);

    let lastUserId = "";
    const syncUser = () => {
      const currentUserId = store.getState().entities.users.currentUserId;
      if (currentUserId !== lastUserId) {
        lastUserId = currentUserId;
        store.dispatch(setCurrentUserId(currentUserId));
      }
    };
    this.stopWatchingUser = store.subscribe(syncUser);
    syncUser();

    registry.registerRHSPluginPopoutListener?.(
      manifest.id,
      (teamName, _channelName, listeners) => {
        // A blocked browser popup returns an empty listener set. Each opened
        // window loads its own feed using Mattermost's selected team/channel.
        listeners.onMessageFromPopout?.((channel, payload) => {
          if (
            channel !== MARK_POPOUT_CONTEXT_READ ||
            !isMarkPopoutContextReadPayload(payload)
          )
            return;
          const team = store.getState().entities.teams.teams[payload.teamId];
          if (team?.name === teamName) {
            store.dispatch(
              markEventsRead(payload.teamId, payload.eventIds, payload.seenAt),
            );
          }
        });
      },
    );

    const sidebar = registry.registerRightHandSidebarComponent(
      RHSView,
      <TimelineTitle />,
    );

    if (!window.WebappUtils?.popouts?.isPopoutWindow()) {
      const watcher = watchChannelEntry(store, sidebar);
      this.stopWatching = watcher.stop;
      registry.registerReconnectHandler(() => {
        store.dispatch({ type: RECONNECT });
        watcher.refresh();
      });
    } else {
      registry.registerReconnectHandler(() =>
        store.dispatch({ type: RECONNECT }),
      );
    }
    this.removeReconnectHandler = () => registry.unregisterReconnectHandler();
    registry.registerChannelHeaderButtonAction(
      Icon,
      () => store.dispatch(sidebar.toggleRHSPlugin),
      <FormattedMessage {...messageDescriptor("chrome.title")} />,
      <FormattedMessage {...messageDescriptor("chrome.toggle")} />,
    );

    registry.registerWebSocketEventHandler(
      `custom_${manifest.id}_new_event`,
      (message: NewEventWebSocketMessage) => {
        const action = parseNewEventWebSocket(message.data.event);
        if (action) {
          store.dispatch(action);
          store.dispatch(receivedUnreadEvents([action.event]));
        }
      },
    );

    registry.registerWebSocketEventHandler(
      `custom_${manifest.id}_updated_event`,
      (message: NewEventWebSocketMessage) => {
        const action = parseUpdatedEventWebSocket(message.data.event);
        if (action) {
          store.dispatch(action);
          store.dispatch(receivedUnreadEvents([action.event]));
        }
      },
    );

    registry.registerWebSocketEventHandler(
      `custom_${manifest.id}_removed_event`,
      ({ data }) => {
        if (
          typeof data?.event_id === "string" &&
          data.event_id &&
          typeof data.team_id === "string" &&
          data.team_id &&
          typeof data.channel_id === "string"
        ) {
          store.dispatch(
            removedEvent(data.team_id, data.event_id, data.channel_id),
          );
        }
      },
    );

    registry.registerWebSocketEventHandler<{ payload: string }>(
      `custom_${manifest.id}_reaction_updated`,
      (msg: ReactionUpdatedWebSocketMessage) => {
        const action = parseReactionWebSocket(msg.data.payload);
        if (action) {
          const userId = store.getState().entities.users.currentUserId || "";
          const nextAction = {
            ...action,
            currentUserId: userId,
          };
          store.dispatch(nextAction);
        }
      },
    );
  }
}

declare global {
  interface Window {
    registerPlugin(pluginId: string, plugin: Plugin): void;
  }
}

window.registerPlugin(manifest.id, new Plugin());

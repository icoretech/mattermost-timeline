import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MARK_EVENTS_READ,
  RECEIVED_UNREAD_EVENTS,
  RECONNECT,
  REMOVED_EVENT,
  SET_CURRENT_USER_ID,
} from "./actions";
import { catalogs } from "./i18n_catalogs";
import manifest from "./manifest";
import { withIntl } from "./test_utils";
import type { RHSPluginPopoutListeners } from "./types/mattermost-webapp";

describe("plugin entrypoint", () => {
  afterEach(() => {
    vi.resetModules();
    Reflect.deleteProperty(window, "registerPlugin");
    Reflect.deleteProperty(window, "WebappUtils");
  });

  it("registers the plugin on load", async () => {
    const registerPlugin = vi.fn();
    window.registerPlugin = registerPlugin;

    await import("./index");

    expect(registerPlugin).toHaveBeenCalledTimes(1);
    expect(registerPlugin).toHaveBeenCalledWith(
      manifest.id,
      expect.any(Object),
    );
  });

  it("honors read acknowledgements from a popout of the opened team after parent navigation", async () => {
    const registerPlugin = vi.fn();
    const dispatch = vi.fn();
    let popoutListener:
      | ((
          teamName: string,
          channelName: string | undefined,
          listeners: RHSPluginPopoutListeners,
        ) => void)
      | undefined;
    window.registerPlugin = registerPlugin;
    window.WebappUtils = {
      popouts: {
        isPopoutWindow: vi.fn(() => true),
        onMessageFromParent: vi.fn(),
        sendToParent: vi.fn(),
      },
    };
    await import("./index");

    const plugin = registerPlugin.mock.calls[0][1] as {
      initialize: (registry: unknown, store: unknown) => void;
    };

    const store = {
      subscribe: vi.fn(() => () => {}),
      dispatch,
      getState: () => ({
        entities: {
          users: { currentUserId: "user123" },
          teams: {
            currentTeamId: "other",
            teams: {
              team123: { name: "team-name" },
              other: { name: "other-team" },
            },
          },
          channels: { currentChannelId: "other-channel" },
        },
      }),
    };

    const registry = {
      registerReducer: vi.fn(),
      registerTranslations: vi.fn(),
      registerReconnectHandler: vi.fn(),
      unregisterReconnectHandler: vi.fn(),
      registerAdminConsoleCustomSetting: vi.fn(),
      registerRightHandSidebarComponent: vi.fn(
        (_component: unknown, _title: unknown) => ({
          toggleRHSPlugin: { type: "toggle_rhs" },
        }),
      ),
      registerChannelHeaderButtonAction: vi.fn(),
      registerWebSocketEventHandler: vi.fn(),
      registerRHSPluginPopoutListener: vi.fn((_pluginId, listener) => {
        popoutListener = listener;
      }),
    };

    plugin.initialize(registry, store);

    const { ProjectLinks } = await import("./components/project_links");
    expect(registry.registerAdminConsoleCustomSetting).toHaveBeenCalledWith(
      "ProjectLinks",
      ProjectLinks,
      { showTitle: false },
    );

    const translationsForLocale =
      registry.registerTranslations.mock.calls[0]?.[0];
    expect(typeof translationsForLocale).toBe("function");
    expect(translationsForLocale("ko")[`${manifest.id}.chrome.title`]).toBe(
      "이벤트",
    );
    const registeredTitle: unknown =
      registry.registerRightHandSidebarComponent.mock.calls[0]?.[1];
    if (!React.isValidElement(registeredTitle))
      throw new TypeError("Expected a reactive native sidebar title");
    for (const [locale, messages] of Object.entries(catalogs)) {
      const title = document.createElement("div");
      title.innerHTML = renderToStaticMarkup(withIntl(registeredTitle, locale));
      expect(title.textContent, locale).toBe(messages["chrome.title"]);
      const icons = title.querySelectorAll("svg");
      expect(icons, locale).toHaveLength(1);
      expect(icons[0]?.getAttribute("aria-hidden"), locale).toBe("true");
      expect(icons[0]?.getAttribute("focusable"), locale).toBe("false");
      expect(icons[0]?.getAttribute("width"), locale).toBe("16");
      expect(icons[0]?.getAttribute("height"), locale).toBe("16");
    }

    expect(registry.registerRHSPluginPopoutListener).toHaveBeenCalledWith(
      manifest.id,
      expect.any(Function),
    );
    expect(window.WebappUtils?.popouts?.sendToParent).not.toHaveBeenCalled();
    // The host gives the plugin an empty set when the browser blocks window.open.
    popoutListener?.("team-name", "channel-name", {});
    let notify: ((channel: string, payload: unknown) => void) | undefined;
    popoutListener?.("team-name", "channel-name", {
      onMessageFromPopout: (callback) => {
        notify = callback;
      },
    });
    dispatch.mockClear();
    const ack = {
      teamId: "team123",
      eventIds: ["event-1"],
      seenAt: { "event-1": 123 },
    };
    notify?.("TIMELINE_MARK_CONTEXT_READ", { ...ack, teamId: "other" });
    notify?.("TIMELINE_MARK_CONTEXT_READ", {
      ...ack,
      seenAt: { "event-2": 456 },
    });
    expect(dispatch).not.toHaveBeenCalled();
    notify?.("TIMELINE_MARK_CONTEXT_READ", ack);
    expect(dispatch).toHaveBeenCalledWith({ type: MARK_EVENTS_READ, ...ack });
  });

  it("routes timeline websocket events to unread state and ignores reactions", async () => {
    const registerPlugin = vi.fn();
    const dispatch = vi.fn();
    const handlers = new Map<
      string,
      (message: { data: Record<string, string> }) => void
    >();

    window.registerPlugin = registerPlugin;

    await import("./index");

    const plugin = registerPlugin.mock.calls[0][1] as {
      initialize: (registry: unknown, store: unknown) => void;
      uninitialize: () => void;
    };
    let hostUserId = "";
    let notifyUserChanged: (() => void) | undefined;
    const store = {
      subscribe: vi.fn((listener) => {
        if (!notifyUserChanged) notifyUserChanged = listener;
        return () => {};
      }),
      dispatch,
      getState: () => ({
        entities: {
          users: { currentUserId: hostUserId },
          teams: { currentTeamId: "team123" },
          channels: { currentChannelId: "channel123" },
        },
      }),
    };
    const registry = {
      registerReducer: vi.fn(),
      registerTranslations: vi.fn(),
      registerReconnectHandler: vi.fn(),
      unregisterReconnectHandler: vi.fn(),
      registerAdminConsoleCustomSetting: vi.fn(),
      registerRightHandSidebarComponent: vi.fn(() => ({
        toggleRHSPlugin: { type: "toggle_rhs" },
      })),
      registerChannelHeaderButtonAction: vi.fn(),
      registerRHSPluginPopoutListener: undefined,
      registerWebSocketEventHandler: vi.fn((eventName, handler) => {
        handlers.set(eventName, handler);
      }),
    };

    plugin.initialize(registry, store);

    hostUserId = "user123";
    notifyUserChanged?.();
    expect(dispatch).toHaveBeenCalledWith({
      type: SET_CURRENT_USER_ID,
      currentUserId: "user123",
    });
    hostUserId = "";
    notifyUserChanged?.();
    expect(dispatch).toHaveBeenCalledWith({
      type: SET_CURRENT_USER_ID,
      currentUserId: "",
    });

    const newEvent = {
      id: "event-1",
      team_id: "team123",
      timestamp: 1000,
      title: "new event",
      event_type: "info",
      channels: ["channel123"],
    };
    handlers.get(`custom_${manifest.id}_new_event`)?.({
      data: { event: JSON.stringify(newEvent) },
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: RECEIVED_UNREAD_EVENTS,
        events: [newEvent],
      }),
    );

    dispatch.mockClear();
    const updatedEvent = { ...newEvent, timestamp: 2000 };
    handlers.get(`custom_${manifest.id}_updated_event`)?.({
      data: { event: JSON.stringify(updatedEvent) },
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: RECEIVED_UNREAD_EVENTS,
        events: [updatedEvent],
      }),
    );

    dispatch.mockClear();
    handlers.get(`custom_${manifest.id}_reaction_updated`)?.({
      data: {
        payload: JSON.stringify({
          event_id: "event-1",
          icon: "eyes",
          count: 1,
          user_ids: ["user123"],
        }),
      },
    });

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: RECEIVED_UNREAD_EVENTS }),
    );
    dispatch.mockClear();
    const removed = handlers.get(`custom_${manifest.id}_removed_event`);
    removed?.({ data: { event_id: "event-1", team_id: "team123" } });
    expect(dispatch).not.toHaveBeenCalled();
    removed?.({
      data: { event_id: "event-1", team_id: "team123", channel_id: "" },
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: REMOVED_EVENT,
      teamId: "team123",
      eventId: "event-1",
      channelId: "",
    });
    registry.registerReconnectHandler.mock.calls[0][0]();
    expect(dispatch).toHaveBeenCalledWith({ type: RECONNECT });
    plugin.uninitialize();
    expect(registry.unregisterReconnectHandler).toHaveBeenCalledOnce();
  });
});

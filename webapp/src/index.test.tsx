import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HYDRATE_POPOUT_STATE,
  MARK_EVENTS_READ,
  RECEIVED_UNREAD_EVENTS,
  SET_CURRENT_USER_ID,
  SET_VIEW_CONTEXT,
} from "./actions";
import { catalogs } from "./i18n_catalogs";
import manifest from "./manifest";
import { withIntl } from "./test_utils";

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

  it("registers RHS popout support and hydrates popout state", async () => {
    const registerPlugin = vi.fn();
    const dispatch = vi.fn();
    const pluginState = {
      events: [],
      isLoading: false,
      error: null,
      total: 0,
      newEventIds: [],
      updatedEventIds: [],
      timelineOrder: "oldest_first",
      enableReactions: true,
      currentUserId: "user123",
      viewTeamId: "team123",
      viewChannelId: "channel123",
    };

    let popoutListener:
      | ((
          teamName: string,
          channelName: string | undefined,
          listeners: {
            sendToPopout: (channel: string, data?: unknown) => void;
            onMessageFromPopout: (
              callback: (channel: string, data?: unknown) => void,
            ) => void;
          },
        ) => void)
      | undefined;
    let parentListener: ((channel: string, data?: unknown) => void) | undefined;

    window.registerPlugin = registerPlugin;
    window.WebappUtils = {
      popouts: {
        isPopoutWindow: vi.fn(() => true),
        onMessageFromParent: vi.fn((callback) => {
          parentListener = callback;
        }),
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
          teams: { currentTeamId: "team123" },
          channels: { currentChannelId: "channel123" },
        },
        [`plugins-${manifest.id}`]: pluginState,
      }),
    };

    const registry = {
      registerReducer: vi.fn(),
      registerTranslations: vi.fn(),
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
    expect(window.WebappUtils?.popouts?.sendToParent).toHaveBeenCalledWith(
      "GET_TIMELINE_POPOUT_STATE",
    );

    parentListener?.("SEND_TIMELINE_POPOUT_STATE", {
      teamId: "team123",
      channelId: "channel123",
      currentUserId: "user123",
      pluginState,
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: SET_VIEW_CONTEXT,
        teamId: "team123",
        channelId: "channel123",
      }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: HYDRATE_POPOUT_STATE,
        teamId: "team123",
        channelId: "channel123",
      }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: SET_CURRENT_USER_ID,
        currentUserId: "user123",
      }),
    );

    const sendToPopout = vi.fn();
    popoutListener?.("team-name", "channel-name", {
      sendToPopout,
      onMessageFromPopout: (callback) => callback("GET_TIMELINE_POPOUT_STATE"),
    });

    expect(sendToPopout).toHaveBeenCalledWith(
      "SEND_TIMELINE_POPOUT_STATE",
      expect.objectContaining({
        teamId: "team123",
        channelId: "channel123",
        currentUserId: "user123",
        pluginState,
      }),
    );

    popoutListener?.("team-name", "channel-name", {
      sendToPopout,
      onMessageFromPopout: (callback) =>
        callback("TIMELINE_MARK_CONTEXT_READ", {
          teamId: "team123",
          eventIds: ["event-1"],
        }),
    });

    expect(dispatch).toHaveBeenCalledWith({
      type: MARK_EVENTS_READ,
      teamId: "team123",
      eventIds: ["event-1"],
    });
  });

  it("ignores invalid popout plugin state instead of hydrating it", async () => {
    const registerPlugin = vi.fn();
    const dispatch = vi.fn();
    let parentListener: ((channel: string, data?: unknown) => void) | undefined;

    window.registerPlugin = registerPlugin;
    window.WebappUtils = {
      popouts: {
        isPopoutWindow: vi.fn(() => true),
        onMessageFromParent: vi.fn((callback) => {
          parentListener = callback;
        }),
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
          teams: { currentTeamId: "team123" },
          channels: { currentChannelId: "channel123" },
        },
      }),
    };
    const registry = {
      registerReducer: vi.fn(),
      registerTranslations: vi.fn(),
      registerAdminConsoleCustomSetting: vi.fn(),
      registerRightHandSidebarComponent: vi.fn(() => ({
        toggleRHSPlugin: { type: "toggle_rhs" },
      })),
      registerChannelHeaderButtonAction: vi.fn(),
      registerWebSocketEventHandler: vi.fn(),
      registerRHSPluginPopoutListener: vi.fn(),
    };

    plugin.initialize(registry, store);

    parentListener?.("SEND_TIMELINE_POPOUT_STATE", {
      teamId: "team123",
      channelId: "channel123",
      currentUserId: "user123",
      pluginState: {
        events: [
          {
            id: "event-1",
            team_id: "team123",
            timestamp: 1000,
            title: "malformed event",
            event_type: "info",
            links: [{ url: "https://example.com", label: 123 }],
          },
        ],
        isLoading: false,
        error: null,
        total: 1,
        newEventIds: [],
        updatedEventIds: [],
        timelineOrder: "oldest_first",
        enableReactions: true,
        currentUserId: "user123",
        viewTeamId: "team123",
        viewChannelId: "channel123",
      },
    });

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: HYDRATE_POPOUT_STATE }),
    );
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
    };
    const store = {
      subscribe: vi.fn(() => () => {}),
      dispatch,
      getState: () => ({
        entities: {
          users: { currentUserId: "user123" },
          teams: { currentTeamId: "team123" },
          channels: { currentChannelId: "channel123" },
        },
      }),
    };
    const registry = {
      registerReducer: vi.fn(),
      registerTranslations: vi.fn(),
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
  });
});

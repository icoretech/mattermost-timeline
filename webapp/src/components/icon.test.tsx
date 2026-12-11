import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { createStore } from "redux";
import { vi } from "vitest";

import manifest from "../manifest";
import { withIntl } from "../test_utils";
import Icon from "./icon";
import { TimelineSignalIcon } from "./timeline_signal_icon";

type TestState = {
  entities: {
    users: { currentUserId: string };
    teams: { currentTeamId: string };
    channels: { currentChannelId: string };
  };
} & Record<string, unknown>;

function makeState({
  teamId = "team-1",
  channelId = "channel-1",
  unread = false,
}: {
  teamId?: string;
  channelId?: string;
  unread?: boolean;
} = {}): TestState {
  return {
    entities: {
      users: { currentUserId: "user-1" },
      teams: { currentTeamId: teamId },
      channels: { currentChannelId: channelId },
    },
    [`plugins-${manifest.id}`]: {
      unreadEventIdsByContext: unread
        ? { [`${teamId}:${channelId}`]: { "event-1": 1000 } }
        : {},
    },
  };
}

async function renderIcon(state: TestState, locale = "en") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const store = createStore(() => state);

  await act(async () => {
    root.render(
      withIntl(
        <Provider store={store}>
          <Icon />
        </Provider>,
        locale,
      ),
    );
    await Promise.resolve();
  });

  return { container, root };
}

async function cleanup(root: Root, container: HTMLElement) {
  await act(async () => {
    root.unmount();
  });
  container.remove();
}

describe("Icon", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("shows the Events launcher without an unread indicator", async () => {
    const { container, root } = await renderIcon(makeState());

    const icon = container.querySelector('[role="img"]');
    expect(icon?.tagName.toLowerCase()).toBe("svg");
    expect(icon?.getAttribute("aria-label")).toBe("Events");
    expect(icon?.getAttribute("aria-hidden")).toBe("false");
    expect(icon?.getAttribute("width")).toBe("16");
    expect(icon?.getAttribute("height")).toBe("16");
    expect(icon?.classList.contains("lucide-satellite-dish")).toBe(true);
    expect(icon?.querySelector("circle")).toBeNull();

    await cleanup(root, container);
  });

  it("renders a red unread dot when current context has unread events", async () => {
    const { container, root } = await renderIcon(makeState({ unread: true }));

    const icon = container.querySelector('[role="img"]');
    const unreadDot = icon?.querySelector("circle");
    expect(unreadDot).not.toBeNull();
    expect(unreadDot?.getAttribute("cx")).toBe("19");
    expect(unreadDot?.getAttribute("cy")).toBe("5");
    expect(unreadDot?.getAttribute("r")).toBe("4");
    expect(unreadDot?.getAttribute("fill")).toBe("var(--error-text, #d24b4e)");
    expect(unreadDot?.getAttribute("stroke")).toBe(
      "var(--center-channel-bg, #fff)",
    );
    expect(icon?.getAttribute("aria-label")).toBe("Unread events");
    expect(icon?.getAttribute("aria-hidden")).toBe("false");
    expect(icon?.classList.contains("lucide-satellite-dish")).toBe(true);
    expect(icon?.lastElementChild).toBe(unreadDot);

    await cleanup(root, container);
  });

  it.each([
    { unread: false, label: "Eventi" },
    { unread: true, label: "Ci sono eventi non letti" },
  ])(
    "uses the host locale for the launcher label when unread is $unread",
    async ({ unread, label }) => {
      const { container, root } = await renderIcon(makeState({ unread }), "it");

      expect(
        container.querySelector('[role="img"]')?.getAttribute("aria-label"),
      ).toBe(label);

      await cleanup(root, container);
    },
  );
});

describe("TimelineSignalIcon", () => {
  it.each([16, 40])(
    "hides the decorative icon from assistive technology at size %i",
    (size) => {
      const container = document.createElement("div");

      container.innerHTML = renderToStaticMarkup(
        <TimelineSignalIcon size={size} />,
      );

      const icon = container.querySelector("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(icon?.getAttribute("focusable")).toBe("false");
      expect(icon?.hasAttribute("aria-label")).toBe(false);
      expect(icon?.hasAttribute("role")).toBe(false);
      expect(icon?.getAttribute("width")).toBe(String(size));
      expect(icon?.getAttribute("height")).toBe(String(size));
    },
  );
});

import React, { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { withIntl } from "../test_utils";
import type { ReactionClientSummary, TimelineUser } from "../types/timeline";
import ReactionPill from "./reaction_pill";

describe("ReactionPill", () => {
  const summary: ReactionClientSummary = {
    count: 1,
    self: false,
    recent_users: ["user-1"],
  };

  const renderPill = (user: TimelineUser) =>
    renderToStaticMarkup(
      withIntl(
        React.createElement(ReactionPill, {
          icon: "eyes",
          summary,
          onToggle: () => undefined,
          onFetchUsers: async () => [],
          getUser: () => user,
        }),
      ),
    );

  it("uses the internal Mattermost avatar endpoint instead of avatar_url fallback", () => {
    const html = renderPill({
      username: "alice",
      avatar_url: "https://attacker.invalid/pixel.png",
      last_picture_update: 0,
    });

    expect(html).toContain('src="/api/v4/users/user-1/image"');
    expect(html).not.toContain("https://attacker.invalid/pixel.png");
  });

  it("loads reaction users on focus across Strict Mode effect replays", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          withIntl(
            <StrictMode>
              <ReactionPill
                icon="eyes"
                summary={summary}
                onToggle={() => {}}
                onFetchUsers={async () => ["user-1"]}
                getUser={() => ({ username: "reader", last_picture_update: 0 })}
              />
            </StrictMode>,
          ),
        ),
      );
      const pill = container.querySelector("button");
      await act(async () => pill?.focus());
      expect(pill?.getAttribute("title")).toBe("reader");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
  it("loads avatars from the configured Mattermost subpath with their picture version", () => {
    const original = window.basename;
    window.basename = "/chat";
    try {
      const html = renderPill({ username: "reader", last_picture_update: 123 });
      expect(html).toContain('src="/chat/api/v4/users/user-1/image?_=123"');
    } finally {
      window.basename = original;
    }
  });

  it.each([
    [1, "I've seen this: 1 reaction"],
    [2, "I've seen this: 2 reactions"],
  ])(
    "exposes the reaction meaning and count for %i reactions",
    (count, label) => {
      const container = document.createElement("div");
      container.innerHTML = renderToStaticMarkup(
        withIntl(
          <ReactionPill
            icon="eyes"
            summary={{ ...summary, count, self: true }}
            onToggle={() => undefined}
            onFetchUsers={async () => []}
            getUser={() => undefined}
          />,
        ),
      );

      expect(
        container.querySelector("button")?.getAttribute("aria-label"),
      ).toBe(label);
      expect(
        container.querySelector("button")?.getAttribute("aria-pressed"),
      ).toBe("true");
    },
  );
});

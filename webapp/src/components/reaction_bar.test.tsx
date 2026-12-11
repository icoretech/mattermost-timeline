import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { withIntl } from "../test_utils";
import ReactionBar from "./reaction_bar";
import { REACTIONS } from "./reactions";
import reactionContract from "./reactions.json";

describe("REACTIONS", () => {
  it("uses the checked-in reaction contract as its picker source", () => {
    expect(REACTIONS.map(({ icon, label }) => ({ icon, label }))).toEqual(
      reactionContract,
    );
    expect(REACTIONS.every((reaction) => Boolean(reaction.Icon))).toBe(true);
  });
});

it("returns keyboard focus to the trigger after dismissing or choosing a reaction", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const add = vi.fn();
  try {
    await act(async () =>
      root.render(
        withIntl(
          <ReactionBar
            onAddReaction={add}
            onRemoveReaction={vi.fn()}
            onFetchUsers={async () => []}
            getUser={() => undefined}
          />,
        ),
      ),
    );
    const toggle = container.querySelector<HTMLButtonElement>(
      ".reaction-bar__toggle",
    );
    const option = container.querySelector<HTMLButtonElement>(
      ".reaction-bar__tray-btn",
    );
    if (!toggle || !option) throw new Error("Missing reaction picker");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(option.closest('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => toggle.click());
    option.focus();
    await act(async () =>
      option.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(add).not.toHaveBeenCalled();
    await act(async () => toggle.click());
    option.focus();
    await act(async () => option.click());
    expect(add).toHaveBeenCalledWith(REACTIONS[0].icon);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

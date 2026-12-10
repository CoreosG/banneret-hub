// The Banneret menu (the "Banneret" chip under the composer) in a Personal No project chat: its
// Approval controls stay hidden without a workspace policy, and the menu remembers its section.
import { expect } from "e2e";

import { test, WEB } from "./hub.ts";
import { addWorkspace, noProjectId, startThread, TOOL_AGENT_ID, useToolAgent } from "./support.ts";

const TITLE = "Menu check";

test(
  "Banneret menu remembers its section and hides approval controls without policy",
  WEB,
  async ({ t3, app, browser }) => {
    await t3.project("menu-check");
    // A company this machine was listed in but never joined: no relay enrolment backs it.
    const restoreWorkspace = await addWorkspace({
      id: "ent-0123456789abcdef",
      name: "Never Joined",
      kind: "enterprise",
      projectKeys: [],
      updatedAt: "2026-12-01T00:00:00.000Z",
      relay: { origin: "https://relay.never-joined.invalid", displayName: "Never Joined" },
    });
    const agent = await useToolAgent();
    try {
      const thread = await startThread({
        project: await noProjectId(app.baseUrl ?? ""),
        message: "List tools",
        provider: TOOL_AGENT_ID,
        model: "default",
        title: TITLE,
      });
      expect((await agent.read()).map((tool) => tool.name)).toContain("banneret_thread_move");

      await t3.open(thread);
      const chip = browser.locator("[data-banneret-chip]");
      await expect(chip).toBeVisible();
      await chip.tap();
      const menu = browser.locator("[data-banneret-settings]");
      const sections = menu.getByRole("toolbar", "Sections");
      await sections.getByRole("button", "Tools").tap();
      await expect(sections.getByRole("button", "Tools")).toHaveAttribute("aria-pressed", "true");
      const listed = await browser.evaluate(() =>
        [...document.querySelectorAll("[data-banneret-settings] [data-banneret-setting]")]
          .map((row) => row.getAttribute("data-banneret-setting") ?? "")
          .filter((id) => id.startsWith("banneret_"))
          .toSorted(),
      );
      expect(listed).toEqual([]);

      // Closed and opened again, the menu shows the section it was left on.
      await browser.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await chip.tap();
      await expect(sections.getByRole("button", "Tools")).toHaveAttribute("aria-pressed", "true");

      await sections.getByRole("button", "Relay").tap();
      await expect(menu.getByRole("radio", /^Ask first/)).toBeHidden();
      await expect(chip).toHaveText("Banneret");
    } finally {
      await agent.restore();
      await restoreWorkspace();
    }
  },
);

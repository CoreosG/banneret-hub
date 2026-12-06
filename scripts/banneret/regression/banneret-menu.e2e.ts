// The Banneret menu (the "Banneret" chip under the composer) in a Personal No project chat: its
// Tools list is exactly the tools the chat's agent is offered, it reopens where it was left, and
// its chip names what changed. The home also holds a company it never joined.
import { expect } from "e2e";

import { test, WEB } from "./hub.ts";
import {
  addWorkspace,
  noProjectId,
  startThread,
  TOOL_AGENT_ID,
  useToolAgent,
  type ListedTool,
} from "./support.ts";

const TITLE = "Menu check";

/**
 * The listed tools a thread's Banneret menu should offer a setting for: the ones the server holds
 * for a person's say. Every Banneret tool carries explicit read-only and destructive hints, so
 * that is each one not marked read-only, or marked destructive.
 */
const settable = (tools: ReadonlyArray<ListedTool>) =>
  tools
    .filter(
      (tool) =>
        tool.name.startsWith("banneret_") &&
        ![
          "banneret_agent_answer",
          "banneret_agent_ask",
          "banneret_thread_move",
          "banneret_open_item",
          "banneret_project_orchestrator",
        ].includes(tool.name) &&
        (tool.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint === true),
    )
    .map((tool) => tool.name)
    .toSorted();

test(
  "Banneret menu lists the chat's own tools, reopens on its last section and names changes",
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
      const offered = settable(await agent.read());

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
      expect(listed).toEqual(offered);

      // Closed and opened again, the menu shows the section it was left on.
      await browser.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await chip.tap();
      await expect(sections.getByRole("button", "Tools")).toHaveAttribute("aria-pressed", "true");

      await sections.getByRole("button", "Relay").tap();
      await menu.getByRole("radio", /^Allow/).tap();
      await expect(chip).toHaveText("Banneret · Allow");
      await menu.getByRole("radio", /^Ask first/).tap();
      await expect(chip).toHaveText("Banneret");

      await sections.getByRole("button", "Tools").tap();
      const first = offered[0];
      expect(first).toBeDefined();
      const row = browser.locator(`[data-banneret-setting="${first}"]`);
      const current = await browser.evaluate(
        (id) =>
          document
            .querySelector(`[data-banneret-setting="${id}"] [role=radio][aria-checked=true]`)
            ?.textContent?.trim() ?? "",
        first!,
      );
      const other = current === "Off" ? "Ask" : "Off";
      await row.getByRole("radio", other).tap();
      await expect(chip).toHaveText("Banneret · 1 change");
      await row.getByRole("radio", current).tap();
      await expect(chip).toHaveText("Banneret");
    } finally {
      await agent.restore();
      await restoreWorkspace();
    }
  },
);

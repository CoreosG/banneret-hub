// @effect-diagnostics nodeBuiltinImport:off -- Turns Banneret memory on in the scenario home.
// The Memory setting each kind of thread starts with: an ordinary chat remembers "This chat
// only" and its agent gets no memory tools; a project orchestrator adds the project; the main
// orchestrator adds everything (global).
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { HUB_HOME, test, WEB } from "./hub.ts";
import { noProjectId, sendMessage, startThread, TOOL_AGENT_ID, useToolAgent } from "./support.ts";

/** The "Use Banneret memory on" switch: memory tools are offered only while it is on. */
const MEMORY_ON = NodePath.join(HUB_HOME, "userdata/banneret/use-banneret-memory");

const memoryTools = (tools: ReadonlyArray<{ readonly name: string }>) =>
  tools.filter((tool) => tool.name.startsWith("banneret_memory_")).map((tool) => tool.name);

test(
  "Memory starts as This chat only, + project or + global by thread kind",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("memory-labels");
    await NodeFSP.writeFile(MEMORY_ON, "");
    const agent = await useToolAgent();
    try {
      const chat = await startThread({
        project: await noProjectId(app.baseUrl ?? ""),
        message: "List tools",
        provider: TOOL_AGENT_ID,
        model: "default",
        title: "Ordinary chat",
      });
      expect(memoryTools(await agent.read())).toEqual([]);
      const projectLead = await startThread({
        project,
        message: "Hello",
        provider: TOOL_AGENT_ID,
        model: "default",
        title: "Project lead",
      });
      const main = await startThread({
        project,
        message: "Hello",
        provider: TOOL_AGENT_ID,
        model: "default",
        title: "Main lead",
      });

      const designate = async (title: string, role: string) => {
        await screen.getByRole("button", `Thread actions for ${title}`).tap();
        await screen.getByRole("menuitem", "Orchestrator").tap();
        await screen.getByRole("menuitem", role).tap();
      };
      const memoryValue = async () => {
        const chip = browser.locator("[data-banneret-chip]");
        await chip.tap();
        const menu = browser.locator("[data-banneret-settings]");
        await menu.getByRole("toolbar", "Sections").getByRole("button", "Memory").tap();
        const checked = browser.locator(
          '[data-banneret-settings] [role=radiogroup][aria-label="Memory"] [aria-checked=true]',
        );
        await expect(checked).toBeVisible();
        const label = (await checked.textContent()) ?? "";
        await browser.keyboard.press("Escape");
        return label;
      };

      await t3.open(chat);
      expect(await memoryValue()).toMatch(/^This chat only/);

      await t3.open(projectLead);
      await designate("Project lead", "Use as this project's orchestrator");
      await expect.poll(memoryValue).toMatch(/^This chat \+ project/);

      await t3.open(main);
      await designate("Main lead", "Make my main orchestrator for Personal");
      await expect.poll(memoryValue).toMatch(/^This chat \+ global/);
      // The listing is real: the main orchestrator is offered the memory tools the chat was not.
      await agent.clear();
      await sendMessage(main.threadId, "List tools");
      expect(memoryTools(await agent.read()).length).toBeGreaterThan(0);
    } finally {
      await agent.restore();
      await NodeFSP.rm(MEMORY_ON, { force: true });
    }
  },
);

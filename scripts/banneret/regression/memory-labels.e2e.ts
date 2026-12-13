// oxlint-disable effecttsgo/node-builtin-import -- Turns Banneret memory on in the scenario home.
// The memory boxes each kind of thread starts with: an ordinary chat ticks This chat only and its agent
// gets no memory tools; a project orchestrator ticks This chat, Project and Personal; the main
// orchestrator ticks This chat, Workspace and Personal.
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
  "Memory starts with the boxes of the thread kind: chat, project orchestrator, main",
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
      /** The boxes the Memory section shows ticked, as a comma list, once its checkboxes are visible. */
      const memoryValue = async () => {
        const chip = browser.locator("[data-banneret-chip]");
        await chip.tap();
        const menu = browser.locator("[data-banneret-settings]");
        await menu.getByRole("toolbar", "Sections").getByRole("button", "Memory").tap();
        await expect(
          browser
            .locator('[data-banneret-section="memory"] [role=checkbox][aria-checked=true]')
            .first(),
        ).toBeVisible();
        const boxes = await browser.evaluate(
          () =>
            document
              .querySelector('[data-banneret-section="memory"]')
              ?.getAttribute("data-memory-value") ?? "",
        );
        await browser.keyboard.press("Escape");
        return boxes;
      };

      await t3.open(chat);
      expect(await memoryValue()).toBe("chat");

      await t3.open(projectLead);
      await designate("Project lead", "Use as this project's orchestrator");
      await expect.poll(memoryValue).toBe("chat,project,personal");

      await t3.open(main);
      await designate("Main lead", "Make my main orchestrator for Default");
      await expect.poll(memoryValue).toBe("chat,workspace,personal");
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

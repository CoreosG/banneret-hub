/// <reference lib="dom" />
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Stages a local ACP agent for a real MCP call.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const TITLE = "Release orchestrator";
const NOTE = "Keep the release checklist short.";
const EDITED_NOTE = "Use a numbered release checklist.";
const ACP_AGENT = String.raw`
import { createInterface } from "node:readline";

const sessionId = "memory-scenario";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
let mcp;
async function propose() {
  const headers = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    authorization: mcp.T3_ACP_MCP_AUTHORIZATION,
  };
  async function post(message) {
    const response = await fetch(mcp.T3_ACP_MCP_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    const mcpSession = response.headers.get("mcp-session-id");
    if (mcpSession) headers["mcp-session-id"] = mcpSession;
    const body = await response.text();
    if (!response.ok || /"isError":\s*true|"error":\s*\{/.test(body)) throw new Error(body);
  }
  await post({ id: 1, method: "initialize", params: {
    protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "memory-scenario", version: "1" },
  } });
  await post({ method: "notifications/initialized" });
  await post({ id: 2, method: "tools/call", params: {
    name: "banneret_memory_propose",
    arguments: { key: "release-checklist", text: ${JSON.stringify(NOTE)}, source: "Chat",
      kind: "feedback", scope: "personal", why: "Keep release steps readable." },
  } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  try {
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentInfo: { name: "Memory Agent", version: "1" },
        agentCapabilities: {}, authMethods: [] } });
    } else if (method === "session/new") {
      const server = params.mcpServers.find((server) => server.name === "t3-code");
      mcp = Object.fromEntries((server?.env ?? []).map(({ name, value }) => [name, value]));
      send({ id, result: { sessionId } });
    } else if (method === "session/prompt") {
      if (params.prompt.some(({ text }) => text?.includes("Propose a memory note"))) {
        await propose();
        send({ method: "session/update", params: { sessionId, update: {
          sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Memory note proposed." },
        } } });
      }
      send({ id, result: { stopReason: "end_turn" } });
    } else {
      send({ id, error: { code: -32601, message: "Method not found" } });
    }
  } catch (error) {
    send({ id, error: { code: -32603, message: String(error) } });
  }
}
`;

declare global {
  interface Window {
    memoryArchiveErrors: string[];
  }
}

test(
  "Personal memory can be edited and removed without a relay and keeps navigation responsive",
  WEB,
  async ({ t3, browser, screen }) => {
    const project = await t3.project("demo", { "memory-agent.mjs": ACP_AGENT });
    const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");
    const original = await NodeFSP.readFile(settingsPath, "utf8");
    const settings = JSON.parse(original);
    settings.providerInstances["memory-agent"] = {
      driver: "acpRegistry",
      displayName: "Memory Agent",
      enabled: true,
      config: {
        source: "local",
        commandPath: process.execPath,
        commandArgs: [NodePath.join(project, "memory-agent.mjs")],
      },
    };
    settings.defaultModelSelection = { instanceId: "memory-agent", model: "default" };
    await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
    try {
      await browser.addInitScript(() => {
        window.memoryArchiveErrors = [];
        window.addEventListener("error", (event) => window.memoryArchiveErrors.push(event.message));
        window.addEventListener("unhandledrejection", (event) =>
          window.memoryArchiveErrors.push(String(event.reason)),
        );
        const report = console.error;
        console.error = (...args) => {
          window.memoryArchiveErrors.push(args.map(String).join(" "));
          report(...args);
        };
      });
      await t3.open();
      const setup = screen.getByRole("button", "Main orchestrator");
      await expect(setup).toBeVisible();
      // Scenario homes sit inside the checkout, where the server requires a project.
      const { cli } = makeState(T3_HOME);
      const thread = await runPromise(
        cli([
          "thread",
          "start",
          project,
          "Get ready",
          "--title",
          TITLE,
          "--provider",
          "memory-agent",
          "--model",
          "default",
          "--json",
        ]),
      );
      await t3.open({ threadId: (JSON.parse(thread.stdout) as { threadId: string }).threadId });
      await expect(setup).toBeVisible();
      await setup.tap();
      await screen.getByRole("button", /Use an existing thread/).tap();
      await screen.getByRole("list", "Active threads").getByRole("button", TITLE).tap();
      await screen.getByRole("button", "Make my main orchestrator for Default").tap();

      const gear = screen.getByRole("button", { name: "Settings", exact: true });
      const settingsDialog = screen.getByRole("dialog", "Settings");
      const chatSettings = settingsDialog.getByRole("button", { name: "Chat", exact: true });
      const closeSettings = settingsDialog.getByRole("button", { name: "Close", exact: true });
      await expect(settingsDialog).toBeHidden();
      await gear.tap();
      await chatSettings.tap();
      const memory = settingsDialog.getByRole("switch", /Use Banneret memory on/);
      await memory.tap();
      await expect
        .poll(() =>
          browser.evaluate(
            () =>
              document
                .querySelector('[aria-label^="Use Banneret memory on"]')
                ?.getAttribute("aria-checked") ?? null,
          ),
        )
        .toBe("true");
      await closeSettings.tap();
      await expect(settingsDialog).toBeHidden();

      const titleMenu = screen.getByRole("button", `Thread actions for ${TITLE}`);
      await expect(titleMenu).toBeVisible();
      const composer = screen.getByTestId("composer-editor");
      const propose = async (prompt: string) => {
        await composer.focus();
        await browser.keyboard.type(prompt);
        await screen.getByRole("button", "Submit message").tap();
        await screen.getByRole("button", "Approve once").tap();
      };
      await propose("Propose a memory note");
      await expect(screen.getByText("Memory note proposed.")).toBeVisible();

      const openMemory = async () => {
        await titleMenu.tap();
        await screen.getByRole("menuitem", "Memory…").tap();
      };
      await openMemory();
      const memoryPanel = screen.getByRole("region", "Memory");
      const proposal = memoryPanel.getByText(NOTE, { exact: true });
      await expect(proposal).toBeVisible();
      await memoryPanel.getByRole("button", { name: "Confirm", exact: true }).tap();
      await memoryPanel.getByRole("button", { name: "Edit", exact: true }).tap();
      await memoryPanel.getByRole("textbox", "Note text").fill(EDITED_NOTE);
      await memoryPanel.getByRole("button", { name: "Save", exact: true }).tap();
      const edited = memoryPanel.getByText(EDITED_NOTE, { exact: true });
      await expect(edited).toBeVisible();
      const remove = memoryPanel.getByRole("button", { name: "Remove", exact: true });
      const confirmation = screen.getByRole("alertdialog", "Remove this note?");
      await remove.tap();
      await expect(confirmation).toBeVisible();
      await confirmation.getByRole("button", "Cancel").tap();
      await expect(edited).toBeVisible();
      await remove.tap();
      await confirmation.getByRole("button", "Remove note").tap();
      await expect(edited).toBeHidden();
      await expect(screen.getByRole("button", { name: "Undo", exact: true })).toBeHidden();
      await memoryPanel.getByRole("button", "Close Memory").tap();

      await propose("Propose a memory note again");
      await openMemory();
      await expect(proposal).toBeVisible();
      await memoryPanel.getByRole("button", { name: "Dismiss", exact: true }).tap();
      await screen.getByRole("button", "Dismiss proposal").tap();
      await expect(proposal).toBeHidden();
      await memoryPanel.getByRole("button", "Close Memory").tap();
      await expect(memoryPanel).toBeHidden();

      const threadTab = screen.getByRole("tab", TITLE);
      await expect.poll(() => browser.evaluate(() => document.title)).toContain(TITLE);
      const closeTab = threadTab.getByRole("button", { name: `Close ${TITLE}`, exact: true });
      await expect(closeTab).toBeVisible();
      await closeTab.tap();
      await expect(threadTab).toBeHidden();
      await expect(screen.getByRole("tab", "New thread")).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.title)).toContain("New thread");

      await screen.getByRole("list", "Default").getByRole("button", TITLE).tap();
      await expect(titleMenu).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.title)).toContain(TITLE);
      await titleMenu.tap();
      await screen.getByRole("menuitem", "Archive orchestrator").tap();
      await expect(screen.getByRole("button", "Set up orchestrator")).toBeVisible();
      await expect(threadTab).toBeHidden();
      await expect(screen.getByRole("tab", "New thread")).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.title)).toContain("New thread");

      await gear.tap();
      await chatSettings.tap();
      await expect(memory).toBeVisible();
      await closeSettings.tap();
      await expect(settingsDialog).toBeHidden();
      await expect(screen.getByRole("button", "Set up orchestrator")).toBeVisible();
      expect(await browser.evaluate(() => window.memoryArchiveErrors)).toEqual([]);
    } finally {
      await NodeFSP.writeFile(settingsPath, original);
    }
  },
);

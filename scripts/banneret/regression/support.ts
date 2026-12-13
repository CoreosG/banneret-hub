// oxlint-disable effecttsgo/node-builtin-import -- Edits the scenario home's settings and workspace records.
// Shared setup for the regression suite: server settings on the scenario home, the Banneret
// workspace records, and joining a fake company relay through the server's own RPC.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BANNERET_RELAY_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { ScenarioError } from "../../scenarios/shell.ts";
import { makeState, rpcClient, runPromise } from "../../scenarios/t3.ts";
import { TOOL_AGENT } from "./agents.ts";
import { HUB_HOME } from "./hub.ts";
import { fakeRelayModule, type FakeRelay, type FakeRelayOptions } from "./relay-people.ts";
import { personClient } from "./sessions.ts";

export const SETTINGS_PATH = NodePath.join(HUB_HOME, "userdata/settings.json");
export const WORKSPACES_PATH = NodePath.join(HUB_HOME, "userdata/banneret/workspaces.json");

type Json = Record<string, unknown>;

/**
 * Applies `edit` to the server settings until the returned restore runs. The server outlives one
 * test, so every test that changes settings puts them back.
 */
export async function editSettings(edit: (settings: Json) => void) {
  const original = await NodeFSP.readFile(SETTINGS_PATH, "utf8");
  const settings = JSON.parse(original) as Json;
  edit(settings);
  await NodeFSP.writeFile(SETTINGS_PATH, JSON.stringify(settings));
  return () => NodeFSP.writeFile(SETTINGS_PATH, original);
}

/** Registers a local ACP agent: Node runs `args` (a script and its arguments). */
export function useAgent(settings: Json, id: string, args: ReadonlyArray<string>, name: string) {
  settings.providerInstances = {
    ...(settings.providerInstances as Json | undefined),
    [id]: {
      driver: "acpRegistry",
      displayName: name,
      enabled: true,
      config: { source: "local", commandPath: process.execPath, commandArgs: args },
    },
  };
}

/**
 * Starts a fake company relay and joins this machine to it, the way Settings does. Close the
 * relay when the test ends; the joined workspace stays in the scenario home's records.
 */
export async function joinCompany(
  origin: string,
  options: FakeRelayOptions = {},
  hubLogin?: string,
): Promise<FakeRelay> {
  const { startFakeRelay } = await fakeRelayModule();
  const relay = await startFakeRelay({ port: 0, retryAfterMs: 50, chat: true, ...options });
  try {
    await joinRelay(origin, relay, hubLogin);
    return relay;
  } catch (error) {
    await relay.close();
    throw error;
  }
}

export function joinRelay(origin: string, relay: FakeRelay, hubLogin?: string, home = HUB_HOME) {
  return runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* personClient(origin, home);
        const pending = yield* client[BANNERET_RELAY_WS_METHODS.start]({
          origin: relay.url,
          label: "Regression",
          kind: "server",
        });
        if (hubLogin !== undefined) {
          if (!pending.confirmCode)
            return yield* new ScenarioError({ message: "Missing relay confirmation code." });
          relay.approve(pending.confirmCode, { login: hubLogin, role: "founder" });
        }
        yield* client[BANNERET_RELAY_WS_METHODS.status]({}).pipe(
          Effect.repeat({
            until: (list) =>
              list.enrolments.some(
                (view) => view.relayOrigin === relay.url && view.state === "configured",
              ),
            // The server finishes joining on its own schedule and has no change stream for it.
            schedule: Schedule.spaced("100 millis"),
          }),
          Effect.timeout("30 seconds"),
        );
      }),
    ),
  );
}

/** The id of this machine's No project folder, which a CLI `thread start` takes as its project. */
export function noProjectId(origin: string, home = HUB_HOME) {
  return runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(home, origin);
        return (yield* client[WS_METHODS.projectsEnsureScratch]({})).projectId;
      }),
    ),
  );
}

/**
 * Starts a thread through the app's CLI and waits for its first turn. `project` is a project id
 * or folder. Without a title the server generates one from the message.
 */
export async function startThread(input: {
  readonly project: string;
  readonly message: string;
  readonly provider: string;
  readonly model: string;
  readonly title?: string;
}) {
  const { cli } = makeState(HUB_HOME);
  const started = await runPromise(
    cli(
      [
        "thread",
        "start",
        input.project,
        input.message,
        ...(input.title === undefined ? ["--generate-title"] : ["--title", input.title]),
        "--provider",
        input.provider,
        "--model",
        input.model,
        "--wait",
        "--json",
      ],
      [0, 2],
    ).pipe(
      Effect.retry({
        schedule: Schedule.spaced("250 millis"),
        times: 40,
        while: (error) => error.message.includes("is not advertised by provider devReplay"),
      }),
    ),
  );
  return { threadId: (JSON.parse(started.stdout) as { threadId: string }).threadId };
}

/** Sends another message to a thread through the CLI and waits for the turn. */
export async function sendMessage(threadId: string, message: string) {
  const { cli } = makeState(HUB_HOME);
  await runPromise(cli(["thread", "send", threadId, message, "--wait", "--json"], [0, 2]));
}

/** A thread's stored title, read back through the app's CLI. */
export async function threadTitle(threadId: string) {
  const { cli } = makeState(HUB_HOME);
  const shown = await runPromise(cli(["thread", "show", threadId, "--json"]));
  return (JSON.parse(shown.stdout) as { thread: { title: string } }).thread.title;
}

/** An MCP tool answer: its text parts, and whether the tool reported a failure. */
export interface ToolAnswer {
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly isError?: boolean;
  readonly error?: unknown;
}

/** The text of a tool answer. */
export const answerText = (answer: ToolAnswer | undefined) =>
  (answer?.content ?? []).map((part) => part.text ?? "").join("\n");

export interface ListedTool {
  readonly name: string;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

/**
 * Registers the tool agent as a provider until the returned restore runs. `read`
 * returns the listing its last "List tools" turn wrote.
 */
export async function useToolAgent(recipe?: { conversation: string; result: string }) {
  const folder = NodePath.join(HUB_HOME, "regression-agents");
  await NodeFSP.mkdir(folder, { recursive: true });
  const script = NodePath.join(folder, "tool-agent.mjs");
  const listing = NodePath.join(folder, "tools.json");
  await NodeFSP.writeFile(script, TOOL_AGENT);
  await NodeFSP.rm(listing, { force: true });
  await NodeFSP.rm(`${listing}.calls`, { force: true });
  const restore = await editSettings((settings) =>
    useAgent(
      settings,
      TOOL_AGENT_ID,
      [script, listing, ...(recipe === undefined ? [] : [JSON.stringify(recipe)])],
      "Tool Agent",
    ),
  );
  return {
    restore,
    read: async () =>
      JSON.parse(await NodeFSP.readFile(listing, "utf8")) as ReadonlyArray<ListedTool>,
    clear: () => NodeFSP.rm(listing, { force: true }),
    /** What the Hub answered to each "CALL <tool> <json>" turn so far, oldest first. */
    calls: async () =>
      (await NodeFSP.readFile(`${listing}.calls`, "utf8").catch(() => ""))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as ToolAnswer),
  };
}

export const TOOL_AGENT_ID = "regression-tool-agent";

/** Adds a workspace record beside whatever the home already holds, until restore runs. */
export async function addWorkspace(workspace: Json) {
  const original = await NodeFSP.readFile(WORKSPACES_PATH, "utf8").catch(() => undefined);
  const current =
    original === undefined
      ? []
      : ((JSON.parse(original) as { workspaces: ReadonlyArray<Json> }).workspaces ?? []);
  await NodeFSP.mkdir(NodePath.dirname(WORKSPACES_PATH), { recursive: true });
  await NodeFSP.writeFile(WORKSPACES_PATH, JSON.stringify({ workspaces: [...current, workspace] }));
  return async () => {
    // Keep what the test added meanwhile (a joined company), drop only this record.
    const now = JSON.parse(await NodeFSP.readFile(WORKSPACES_PATH, "utf8")) as {
      workspaces: ReadonlyArray<Json>;
    };
    await NodeFSP.writeFile(
      WORKSPACES_PATH,
      JSON.stringify({ workspaces: now.workspaces.filter((entry) => entry.id !== workspace.id) }),
    );
  };
}

// @effect-diagnostics nodeBuiltinImport:off -- Edits the scenario home's settings and workspace records.
// Shared setup for the regression suite: server settings on the scenario home, the Banneret
// workspace records, and joining a fake company relay through the server's own RPC.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BANNERET_RELAY_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { makeState, rpcClient, runPromise } from "../../scenarios/t3.ts";
import { TOOL_AGENT } from "./agents.ts";
import { HUB_HOME } from "./hub.ts";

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

/** What the suite uses of the fake relay package. */
export interface FakeRelay {
  readonly url: string;
  readonly close: () => Promise<void>;
}
type FakeRelayOptions = Readonly<Record<string, unknown>>;

// The scripts package does not depend on the fake, so it is loaded by URL from its own folder,
// which resolves what it imports.
const FAKE_RELAY = new URL("../../../packages/banneret-relay-fake/src/index.ts", import.meta.url);
const startFakeRelay = async (options: FakeRelayOptions): Promise<FakeRelay> =>
  (
    (await import(FAKE_RELAY.href)) as {
      startFakeRelay: (options: FakeRelayOptions) => Promise<FakeRelay>;
    }
  ).startFakeRelay(options);

/**
 * Starts a fake company relay and joins this machine to it, the way Settings does. Close the
 * relay when the test ends; the joined workspace stays in the scenario home's records.
 */
export async function joinCompany(
  origin: string,
  options: FakeRelayOptions = {},
): Promise<FakeRelay> {
  const relay = await startFakeRelay({ port: 0, retryAfterMs: 50, chat: true, ...options });
  try {
    await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* rpcClient(HUB_HOME, origin);
          yield* client[BANNERET_RELAY_WS_METHODS.start]({
            origin: relay.url,
            label: "Regression",
            kind: "server",
          });
          yield* client[BANNERET_RELAY_WS_METHODS.status]({}).pipe(
            Effect.repeat({
              until: (list) =>
                list.enrolments.some(
                  (view) =>
                    view.relayOrigin === new URL(relay.url).origin && view.state === "configured",
                ),
              // The server finishes joining on its own schedule and has no change stream for it.
              schedule: Schedule.spaced("100 millis"),
            }),
            Effect.timeout("30 seconds"),
          );
        }),
      ),
    );
  } catch (error) {
    await relay.close();
    throw error;
  }
  return relay;
}

/** The id of this machine's No project folder, which a CLI `thread start` takes as its project. */
export function noProjectId(origin: string) {
  return runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(HUB_HOME, origin);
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

export interface ListedTool {
  readonly name: string;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

/**
 * Registers the tool agent as a provider until the returned restore runs. `read`
 * returns the listing its last "List tools" turn wrote.
 */
export async function useToolAgent() {
  const folder = NodePath.join(HUB_HOME, "regression-agents");
  await NodeFSP.mkdir(folder, { recursive: true });
  const script = NodePath.join(folder, "tool-agent.mjs");
  const listing = NodePath.join(folder, "tools.json");
  await NodeFSP.writeFile(script, TOOL_AGENT);
  await NodeFSP.rm(listing, { force: true });
  const restore = await editSettings((settings) =>
    useAgent(settings, TOOL_AGENT_ID, [script, listing], "Tool Agent"),
  );
  return {
    restore,
    read: async () =>
      JSON.parse(await NodeFSP.readFile(listing, "utf8")) as ReadonlyArray<ListedTool>,
    clear: () => NodeFSP.rm(listing, { force: true }),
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

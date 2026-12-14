// oxlint-disable effecttsgo/node-builtin-import -- Turns Banneret memory on in the scenario home.
// The memory funnel, on the real server: a chat proposes a note, its orchestrator forwards it, and only the
// person confirms it. A proposal the orchestrator drops stays in Dropped until the person restores it.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { BANNERET_SETTINGS_WS_METHODS, ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { runPromise } from "../../scenarios/t3.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { personClient } from "./sessions.ts";
import {
  answerText,
  noProjectId,
  sendMessage,
  startThread,
  TOOL_AGENT_ID,
  useToolAgent,
} from "./support.ts";

const encodeArgs = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const MEMORY_ON = NodePath.join(HUB_HOME, "userdata/banneret/use-banneret-memory");

test(
  "A chat proposes, the orchestrator forwards, the person confirms; a dropped proposal is restored",
  WEB,
  async ({ app, t3, screen }) => {
    const origin = app.baseUrl ?? "";
    const folder = await t3.project("memory-funnel");
    await NodeFSP.writeFile(MEMORY_ON, "");
    const agent = await useToolAgent();
    try {
      await runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const person = yield* personClient(origin);
            const main = ThreadId.make(
              (yield* Effect.promise(() =>
                startThread({
                  project: folder,
                  message: "Hello",
                  provider: TOOL_AGENT_ID,
                  model: "default",
                  title: "Main lead",
                }),
              )).threadId,
            );
            yield* person["leases.orchestrator"]({ action: "set", threadId: main });
            // The server outlives this test: the next one starts with no main orchestrator again.
            yield* Effect.addFinalizer(() =>
              person["leases.orchestrator"]({ action: "set", threadId: null }).pipe(Effect.ignore),
            );
            const project = yield* Effect.promise(() => noProjectId(origin));
            const chat = yield* Effect.promise(() =>
              startThread({
                project,
                message: "Hello",
                provider: TOOL_AGENT_ID,
                model: "default",
                title: "Working chat",
              }),
            );
            // The chat may propose into the workspace, and nothing reaches the person from it directly.
            yield* person[BANNERET_SETTINGS_WS_METHODS.set]({
              target: { threadId: ThreadId.make(chat.threadId) },
              id: "memory",
              value: ["chat", "workspace"],
            });
            // An agent's write is held until the person says yes: this person says yes to each one once.
            yield* Effect.forkScoped(
              person["plugins.approvals"]({ workspaceId: "personal" }).pipe(
                Stream.runForEach((rows) =>
                  Effect.forEach(
                    rows.filter(
                      (row) =>
                        row.state === "pending" &&
                        ((row.threadId === chat.threadId &&
                          row.name === "banneret_memory_propose") ||
                          (row.threadId === main && row.name === "banneret_memory_triage")),
                    ),
                    (row) =>
                      person["plugins.decide"]({ id: row.id, choice: "once", reason: "" }).pipe(
                        Effect.ignore,
                      ),
                    { discard: true },
                  ),
                ),
                Effect.ignore,
              ),
            );
            const call = (thread: string, tool: string, args: unknown) =>
              Effect.promise(async () => {
                const count = (await agent.calls()).length;
                await sendMessage(thread, `CALL ${tool} ${encodeArgs(args)}`);
                const answer = (await agent.calls())[count];
                const text = answerText(answer);
                if (!answer || answer.isError || answer.error) {
                  throw new Error(`${tool} failed: ${text || "no tool response"}`);
                }
                return text;
              });
            // Retries share a server. A failed attempt can leave a pending proposal in this workspace.
            // Both the key and the rule must differ because equivalent rules are combined.
            const suffix = `-${main.slice(-12)}`;
            const lintKey = `run-lint${suffix}`;
            const tabsKey = `tabs-only${suffix}`;
            const propose = (key: string, text: string) =>
              call(chat.threadId, "banneret_memory_propose", {
                key,
                text,
                source: "regression",
                why: "Seen twice in this chat.",
                kind: "feedback",
                box: "workspace",
              });
            expect(yield* propose(lintKey, `Run lint in repo${suffix}.`)).toContain(lintKey);
            // Held by the orchestrator: the person's queue is still empty.
            const queue = () =>
              person["memory.list"]({ threadId: main, pendingOnly: true }).pipe(
                Effect.map((notes) => notes.filter((note) => note.key.endsWith(suffix))),
              );
            expect((yield* queue()).map((note) => note.key)).toEqual([]);
            const listed = yield* call(main, "banneret_memory_triage", { action: "list" });
            expect(listed).toContain(lintKey);
            yield* call(main, "banneret_memory_triage", {
              action: "forward",
              key: lintKey,
              reason: "Seen in two chats.",
            });
            const waiting = yield* queue();
            expect(waiting.map((note) => note.key)).toEqual([lintKey]);
            // Only the person confirms it.
            yield* Effect.promise(async () => {
              await t3.open({ threadId: main });
              await screen.getByRole("button", "Open Orchestrator surface").tap();
              const memory = screen.getByRole("tab", "Memory");
              await expect(memory).toBeVisible({ timeout: 15000 });
              await memory.tap();
              const confirm = screen.getByRole("button", `Confirm ${lintKey}`);
              await expect(confirm).toBeVisible();
              await app.screenshot("proposal");
              await confirm.tap();
              await expect(confirm).toBeHidden();
            });
            expect((yield* queue()).map((note) => note.key)).toEqual([]);

            const notes = yield* person["memory.list"]({ threadId: main, pendingOnly: false });
            expect(notes.find((note) => note.key === lintKey)?.trust).toBe("confirmed");

            // A proposal the orchestrator drops waits in Dropped, and the person puts it back.
            yield* propose(tabsKey, `Indent rules${suffix}.mk with tabs.`);
            yield* call(main, "banneret_memory_triage", {
              action: "drop",
              key: tabsKey,
              reason: "Only true for one repo.",
            });
            expect((yield* queue()).map((note) => note.key)).toEqual([]);
            const dropped = yield* person["memory.dropped"]({ threadId: main });
            expect(
              dropped
                .filter((entry) => entry.key.endsWith(suffix))
                .map((entry) => [entry.key, entry.reason]),
            ).toEqual([[tabsKey, "Only true for one repo."]]);
            yield* Effect.promise(async () => {
              const droppedList = screen.getByText(/Dropped by orchestrator/);
              await expect(droppedList).toBeVisible({ timeout: 40000 });
              await droppedList.tap();
              await screen.getByRole("button", `Restore ${tabsKey}`).tap();
              await expect(screen.getByRole("button", `Confirm ${tabsKey}`)).toBeVisible();
              await app.screenshot("restored");
            });
            expect((yield* queue()).map((note) => note.key)).toEqual([tabsKey]);
          }),
        ),
      );
    } finally {
      await agent.restore();
      await NodeFSP.rm(MEMORY_ON, { force: true });
    }
  },
);

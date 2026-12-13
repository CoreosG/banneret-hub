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
  async ({ app, t3 }) => {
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
            const propose = (key: string, text: string) =>
              call(chat.threadId, "banneret_memory_propose", {
                key,
                text,
                source: "regression",
                why: "Seen twice in this chat.",
                kind: "feedback",
                box: "workspace",
              });
            expect(yield* propose("run-lint", "Always run the linter before pushing.")).toContain(
              "run-lint",
            );
            // Held by the orchestrator: the person's queue is still empty.
            const queue = () => person["memory.list"]({ threadId: main, pendingOnly: true });
            expect((yield* queue()).map((note) => note.key)).toEqual([]);
            const listed = yield* call(main, "banneret_memory_triage", { action: "list" });
            expect(listed).toContain("run-lint");
            yield* call(main, "banneret_memory_triage", {
              action: "forward",
              key: "run-lint",
              reason: "Seen in two chats.",
            });
            const waiting = yield* queue();
            expect(waiting.map((note) => note.key)).toEqual(["run-lint"]);
            // Only the person confirms it.
            yield* person["memory.confirmProposals"]({
              threadId: main,
              notes: [{ key: "run-lint", version: waiting[0]!.version }],
            });
            expect((yield* queue()).map((note) => note.key)).toEqual([]);

            // A proposal the orchestrator drops waits in Dropped, and the person puts it back.
            yield* propose("tabs-only", "Use tabs in every Makefile.");
            yield* call(main, "banneret_memory_triage", {
              action: "drop",
              key: "tabs-only",
              reason: "Only true for one repo.",
            });
            expect((yield* queue()).map((note) => note.key)).toEqual([]);
            const dropped = yield* person["memory.dropped"]({ threadId: main });
            expect(dropped.map((entry) => [entry.key, entry.reason])).toEqual([
              ["tabs-only", "Only true for one repo."],
            ]);
            yield* person["memory.restoreDropped"]({ threadId: main, key: "tabs-only" });
            expect((yield* queue()).map((note) => note.key)).toEqual(["tabs-only"]);
          }),
        ),
      );
    } finally {
      await agent.restore();
      await NodeFSP.rm(MEMORY_ON, { force: true });
    }
  },
);

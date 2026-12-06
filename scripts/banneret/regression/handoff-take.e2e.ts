import {
  ChatHandoffs,
  Handoff,
  EnvironmentId,
  ThreadId,
  type TakeChoice,
} from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ScenarioError } from "../../scenarios/shell.ts";
import { environmentId, makeState, runPromise } from "../../scenarios/t3.ts";
import { GIVER, handoffTracker, RECEIVER } from "./handoff-tracker.ts";
import { test, WEB } from "./hub.ts";
import { startMachine } from "./machines.ts";
import { enrolPerson, fakeRelayModule } from "./relay-people.ts";
import { personClient } from "./sessions.ts";
import { joinRelay, noProjectId } from "./support.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeHandoffs = Schema.decodeUnknownEffect(ChatHandoffs);
const decodeHandoff = Schema.decodeUnknownEffect(Handoff);

test(
  "A person can take a hand-off by claiming, sending, or starting work here",
  WEB,
  async ({ app }) => {
    const tracker = handoffTracker(["Claim this task", "Send this task", "Start this task"]);
    await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const forge = yield* tracker.forge;
          const { startFakeRelay } = yield* Effect.promise(fakeRelayModule);
          const relay = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startFakeRelay({
                port: 0,
                retryAfterMs: 50,
                autoApprove: false,
                chat: { handoffs: { enabled: true }, agentAsks: { enabled: true } },
              }),
            ),
            (relay) => Effect.promise(relay.close),
          );
          const machine = yield* Effect.acquireRelease(
            Effect.sync(() => startMachine(app.baseUrl ?? "", "Hand-off receiver", {}, forge.env)),
            (machine) => Effect.promise(() => machine.stop()),
          );
          const { host: origin } = yield* Effect.promise(() => machine.ready).pipe(
            Effect.timeout("60 seconds"),
          );
          yield* Effect.promise(() => joinRelay(origin, relay, RECEIVER, machine.home));
          const giver = yield* Effect.promise(() => enrolPerson(relay, GIVER));
          const person = yield* personClient(origin, machine.home);
          const configured = yield* person["banneretRelay.status"]({});
          const receiver = configured.enrolments.find((entry) => entry.relayOrigin === relay.url);
          if (!receiver?.me)
            return yield* new ScenarioError({ message: "Missing receiver enrollment." });
          const { id, login } = receiver.me;
          yield* Effect.promise(() =>
            giver.control("/board/seed", {
              boards: [
                {
                  id: "work",
                  project: { id: "project-work", statusOptions: [], host: forge.host },
                  viewers: [GIVER, RECEIVER],
                },
              ],
              tasks: tracker.issues.map((issue) => ({
                ...issue,
                projectItem: { id: `item-${issue.id}` },
              })),
            }),
          );
          tracker.mirrorWith(giver.control);

          const state = makeState(machine.home).state;
          const main = ThreadId.make(
            (yield* Effect.promise(async () =>
              state.thread({
                project: await noProjectId(origin, machine.home),
                title: "Main orchestrator",
                messages: ["Hello"],
              }),
            )).threadId,
          );
          yield* person["server.banneretThreadMove"]({
            threadId: main,
            projectId: null,
            destinationWorkspace: {
              environmentId: EnvironmentId.make(yield* environmentId(origin)),
              workspaceId: receiver.workspaceId,
            },
          });
          yield* person["leases.orchestrator"]({
            action: "set",
            relayOrigin: relay.url,
            threadId: main,
          });
          const newFolder = path.join(machine.home, "handoff-work");
          yield* fs.makeDirectory(newFolder);
          const choices: readonly TakeChoice[] = [
            { kind: "claim_only" },
            { kind: "send_to_orchestrator" },
            { kind: "start_here", place: { kind: "folder", path: newFolder } },
          ];

          const chat = (action: Parameters<(typeof person)["banneretRelay.chat"]>[0]["action"]) =>
            person["banneretRelay.chat"]({ relayOrigin: relay.url, action }).pipe(
              Effect.flatMap((result) =>
                result.ok
                  ? Effect.succeed(result.value)
                  : Effect.fail(new ScenarioError({ message: result.message })),
              ),
            );
          const snapshot = Effect.fn("regression.handoffSnapshot")(function* () {
            const item = yield* person["orchestration.subscribeShell"]({}).pipe(Stream.runHead);
            if (item._tag !== "Some" || item.value.kind !== "snapshot")
              return yield* new ScenarioError({ message: "Missing thread snapshot." });
            return item.value.snapshot;
          });
          const mainMessages = () =>
            person["orchestration.getThreadProjection"]({ threadId: main }).pipe(
              Effect.map((p) => p.messages),
            );
          const initialMessages = yield* mainMessages();
          const existingThreads = (yield* snapshot()).threads.map((thread) => thread.id);

          for (const [index, choice] of choices.entries()) {
            const task = tracker.issues[index]!;
            const offered = yield* decodeHandoff(
              yield* Effect.promise(() =>
                giver.call("POST", "chat/handoffs", {
                  taskId: task.id,
                  to: { id, login },
                  note: {
                    goal: "Check the release",
                    done: "Built the package",
                    next: "Verify the checks",
                  },
                  key: task.id,
                }),
              ),
            );
            expect(offered.state).toBe("offered");
            expect(yield* chat({ kind: "acceptHandoff", id: offered.id, choice })).toMatchObject({
              state: "accepted",
              step: "waiting_release",
            });
            // The giver releases after acceptance. The Hub that accepted must now take and honor its choice.
            yield* Effect.promise(() => tracker.release(task));
            yield* chat({ kind: "advanceHandoff", id: offered.id });
            const { items } = yield* decodeHandoffs(yield* chat({ kind: "handoffs" }));
            expect(items.find((row) => row.id === offered.id)).toMatchObject({
              state: "closed",
              outcome: "done",
            });
            expect(task.assignees).toEqual([RECEIVER]);
            expect(task.labels).toContain("claimed");
            if (choice.kind === "claim_only") {
              expect(yield* mainMessages()).toEqual(initialMessages);
              expect((yield* snapshot()).threads.map((thread) => thread.id)).toEqual(
                existingThreads,
              );
            } else if (choice.kind === "send_to_orchestrator") {
              expect(encodeJson(yield* mainMessages())).toContain(task.title);
              expect((yield* snapshot()).threads.map((thread) => thread.id)).toEqual(
                existingThreads,
              );
            } else {
              const settled = yield* snapshot();
              const thread = settled.threads.find((thread) => thread.title === task.title);
              if (!thread) return yield* new ScenarioError({ message: "Missing task thread." });
              expect(
                settled.projects.find((project) => project.id === thread.projectId)?.workspaceRoot,
              ).toBe(newFolder);
              const projection = yield* person["orchestration.getThreadProjection"]({
                threadId: thread.id,
              });
              expect(encodeJson(projection.messages)).toContain(task.title);
              expect(encodeJson(yield* mainMessages())).not.toContain(task.title);
            }
          }
        }),
      ),
    );
  },
);

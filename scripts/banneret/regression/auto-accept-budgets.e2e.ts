// oxlint-disable effecttsgo/node-builtin-import -- Reproduce the relay handle ID for a fixture-owned delivery device.
import * as NodeCrypto from "node:crypto";
import {
  ChatAsk,
  ChatAsks,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
  type ModelSelection,
} from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ScenarioError } from "../../scenarios/shell.ts";
import { environmentId, runPromise } from "../../scenarios/t3.ts";
import { BUDGET_MODEL, BUDGET_PROVIDER, useBudgetProvider } from "./budget-provider.ts";
import { test, WEB } from "./hub.ts";
import { laneChannel, OWNER_LOGIN } from "./lane-fixture.ts";
import { personClient } from "./sessions.ts";
import { joinCompany } from "./support.ts";

const decodeAsk = Schema.decodeUnknownEffect(ChatAsk);
const decodeAsks = Schema.decodeUnknownEffect(ChatAsks);
const every = Schedule.spaced("250 millis");
const handleOf = (thread: ThreadId) =>
  "h_" + NodeCrypto.createHash("sha256").update(thread).digest("hex").slice(0, 40);

test(
  "The main orchestrator's Hub counts one by-rule accept and holds asks with unreadable usage",
  WEB,
  async ({ app }) => {
    const origin = app.baseUrl ?? "";
    const restore = await useBudgetProvider();
    try {
      const relay = await joinCompany(
        origin,
        {
          autoApprove: false,
          chat: { agentAsks: { enabled: true } },
        },
        OWNER_LOGIN,
      );
      try {
        const channel = await laneChannel(relay, "budget-lane");
        const askerHandle = "h_budget_asker";
        await channel.asker.call("PUT", `chat/handles/${askerHandle}`, {
          name: "asker",
          threadRef: "budget-asker",
          machineId: channel.asker.machineId,
          provider: "codex",
        });
        await channel.asker.call("PUT", `${channel.members}/${askerHandle}`, { agentLane: true });
        await channel.owner.call("PATCH", "chat/me/settings", {
          agentAskPolicyEdit: {
            kind: "rule",
            add: true,
            rule: { from: { agent: askerHandle }, kinds: ["question"] },
          },
        });

        await runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const owner = yield* personClient(origin);
              const workspace = (yield* owner["banneretRelay.status"]({})).enrolments.find(
                (entry) => entry.relayOrigin === relay.url,
              );
              if (!workspace)
                return yield* new ScenarioError({ message: "Missing budget workspace." });
              const env = EnvironmentId.make(yield* environmentId(origin));
              const { projectId } = yield* owner[WS_METHODS.projectsEnsureScratch]({});
              const main = ThreadId.make(`budget-main-${workspace.workspaceId}`);
              const unreadable = ThreadId.make(`budget-unreadable-${workspace.workspaceId}`);

              const usage = yield* owner["server.banneretUsageGuardWatch"]({}).pipe(
                Stream.filter((status) =>
                  status.accounts.some(
                    (account) =>
                      account.driver === "codex" &&
                      account.reading.kind === "percent" &&
                      account.reading.percent === 10,
                  ),
                ),
                Stream.runHead,
                Effect.timeout("45 seconds"),
              );
              expect(usage._tag).toBe("Some");
              const create = Effect.fn("regression.createBudgetThread")(function* (
                threadId: ThreadId,
                title: string,
                modelSelection: ModelSelection,
                driver: string,
              ) {
                yield* owner["orchestration.dispatchCommand"]({
                  type: "thread.create",
                  commandId: CommandId.make(threadId),
                  threadId,
                  projectId,
                  title,
                  modelSelection,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdBy: "user",
                  creationSource: "web",
                });
                yield* owner["server.banneretThreadMove"]({
                  threadId,
                  projectId: null,
                  destinationWorkspace: { environmentId: env, workspaceId: workspace.workspaceId },
                });
                const handle = handleOf(threadId);
                // Keep the answering delivery on the fixture device. This scenario exercises acceptance and its budget.
                yield* Effect.promise(() =>
                  channel.owner.call("PUT", `chat/handles/${handle}`, {
                    name: title,
                    threadRef: threadId,
                    machineId: channel.owner.machineId,
                    provider: driver,
                  }),
                );
                yield* Effect.promise(() =>
                  channel.owner.call("PUT", `${channel.members}/${handle}`, { agentLane: true }),
                );
                return handle;
              });

              yield* owner["server.banneretAutoBudgetSet"]({
                relayOrigin: relay.url,
                kind: "dailyCap",
                cap: 1,
              });
              const readableHandle = yield* create(
                main,
                "reader",
                { instanceId: BUDGET_PROVIDER, model: BUDGET_MODEL },
                "codex",
              );
              yield* owner["leases.orchestrator"]({
                action: "set",
                relayOrigin: relay.url,
                threadId: main,
              });
              const unreadableHandle = yield* create(
                unreadable,
                "unknown-usage",
                {
                  instanceId: ProviderInstanceId.make("devReplay"),
                  model: "showcase",
                },
                "acpRegistry",
              );

              // The real Hub holding the designation changes the relay from its default to machine-side decisions.
              yield* Effect.promise(async () => {
                await expect
                  .poll(() => channel.owner.call("GET", "chat/me/settings"), { timeout: 75_000 })
                  .toMatchObject({ agentAsks: { autoDecision: "owner_machine" } });
              });
              const sendAsk = (key: string, handle: string, question: string) =>
                Effect.promise(() =>
                  channel.asker.call("POST", "chat/asks", {
                    asHandle: askerHandle,
                    to: { kind: "agent", handle },
                    question,
                    doneWhen: "Name the check.",
                    threadRootId: channel.root,
                    key,
                  }),
                ).pipe(Effect.flatMap(decodeAsk));
              const ownerAsks = () =>
                Effect.promise(() => channel.owner.call("GET", "chat/asks?role=owner")).pipe(
                  Effect.flatMap(decodeAsks),
                  Effect.map((page) => page.items),
                );
              const count = () =>
                owner["server.banneretAutoBudgets"]({ relayOrigin: relay.url }).pipe(
                  Effect.map((budget) => budget.today.overall),
                );
              const waitReason = (askId: string, reason: "unreadable" | "daily_cap") =>
                owner["server.banneretAskWaits"]({ relayOrigin: relay.url }).pipe(
                  Effect.repeat({
                    until: (waits) =>
                      waits.some((wait) => wait.askId === askId && wait.reason === reason),
                    schedule: every,
                  }),
                  Effect.timeout("30 seconds"),
                );

              const unknown = yield* sendAsk(
                "unknown",
                unreadableHandle,
                "Which check has unknown usage?",
              );
              expect(unknown.state).toBe("waiting_owner");
              yield* waitReason(unknown.id, "unreadable");
              expect((yield* ownerAsks()).find((ask) => ask.id === unknown.id)).toMatchObject({
                state: "waiting_owner",
                ruleMatch: true,
              });
              expect(yield* count()).toBe(0);

              const ask = yield* sendAsk("first", readableHandle, "Which release check passed?");
              yield* ownerAsks().pipe(
                Effect.repeat({
                  until: (asks) =>
                    asks.some(
                      (item) => item.id === ask.id && item.state === "open" && item.byRule === true,
                    ),
                  schedule: every,
                }),
                Effect.timeout("30 seconds"),
              );
              const duplicate = yield* sendAsk(
                "first",
                readableHandle,
                "Which release check passed?",
              );
              expect(duplicate.id).toBe(ask.id);
              const capped = yield* sendAsk(
                "second",
                readableHandle,
                "Which check should run next?",
              );
              yield* waitReason(capped.id, "daily_cap");
              expect(yield* count()).toBe(1);
              const asks = yield* ownerAsks();
              expect(asks.filter((item) => item.byRule === true).map((item) => item.id)).toEqual([
                ask.id,
              ]);
              expect(asks.find((item) => item.id === capped.id)).toMatchObject({
                state: "waiting_owner",
                ruleMatch: true,
              });
              expect(asks.find((item) => item.id === unknown.id)?.state).toBe("waiting_owner");
            }),
          ),
        );
      } finally {
        await relay.close();
      }
    } finally {
      await restore();
    }
  },
);

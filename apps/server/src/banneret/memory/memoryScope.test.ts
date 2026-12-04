import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  ThreadId,
  type MemoryRole,
  type MemoryScope,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { saveThreadMemory } from "../plugins/threadSettings.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { put } from "../Workspaces.ts";
import { memoryAccess } from "./access.ts";
import { agentAccess, agentMemoryScope, notesFor } from "./agentAccess.ts";
import { chatMemory } from "./chatMemory.ts";
import { chatMemoryDir, forgetDeletedThread, setupChatMemory } from "./chatSummary.ts";
import { setupIndexHook } from "./indexDelivery.ts";
import { memorySettingsHandlers } from "./settings.ts";
import { standingRulesLabel } from "./store.ts";

const environmentId = EnvironmentId.make("scope-test");
const threadId = ThreadId.make("scope-chat");
const shell = liveThreadShell(threadId);
const updatedAt = DateTime.makeUnsafe("2100-01-01T00:00:00Z");

type Item = { type: string; runId: RunId; ordinal: number; status: string; text?: string };
let runs: Array<{ id: RunId; ordinal: number; providerInstanceId: string; status: string }> = [];
let turnItems: Item[] = [];
let guestShare = false;
const summaries: string[] = [];
const prompts: string[] = [];

const turn = (n: number, items: ReadonlyArray<Omit<Item, "runId" | "ordinal" | "status">>) => {
  const id = RunId.make(`run-${n}`);
  runs.push({ id, ordinal: n, providerInstanceId: "codex", status: "completed" });
  turnItems = items.map((item, i) => ({
    ...item,
    runId: id,
    ordinal: n * 10 + i,
    status: "completed",
  }));
  return {
    type: "run.updated",
    id: EventId.make(`run-${n}-done`),
    threadId,
    occurredAt: updatedAt,
    payload: { id, ordinal: n, status: "completed", providerInstanceId: "codex" },
  } as unknown as OrchestrationV2DomainEvent;
};

const layers = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(ThreadManagementService)({
    getThreadShell: () => Effect.succeed(shell),
    getThreadRecords: () =>
      Effect.succeed({
        ...idleThreadProjection(shell),
        runs,
        turnItems,
        messages: runs.map((run) => ({
          id: `ask-${run.ordinal}`,
          role: "user",
          text: `Ask ${run.ordinal} on ${run.providerInstanceId}`,
          runId: run.id,
          streaming: false,
        })),
        thread: {
          ...idleThreadProjection(shell).thread,
          ...(guestShare && { guestShare: { id: "share" } }),
        },
      } as unknown as OrchestrationV2ThreadProjection),
  }),
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  Layer.mock(ProjectEnrichmentService)({ readRepositoryIdentity: () => Effect.succeed(null) }),
  Layer.mock(ProviderInstanceRegistry)({
    getInstance: () =>
      Effect.succeed({
        snapshot: {
          getSnapshot: Effect.succeed({
            driver: "codex",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
          }),
        },
        textGeneration: {
          runStructured: (request: { prompt: string }) =>
            Effect.sync(() => {
              prompts.push(request.prompt);
              summaries.push(`summary ${summaries.length + 1}`);
              return {
                goal: summaries.at(-1)!,
                decisions: [],
                currentStep: "Testing",
                openItems: [],
                files: [],
              };
            }),
        },
      } as never),
  }),
  Layer.mock(ProviderInstallationGate)({ execute: (_, effect) => effect as never }),
  Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
  Layer.mock(BanneretRelayFeed)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "memory-scope-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

/** A Personal workspace, the thread in `role`, and one project fact, one personal fact, one rule. */
const world = (role: MemoryRole) =>
  Effect.gen(function* () {
    runs = [];
    turnItems = [];
    guestShare = false;
    summaries.length = 0;
    prompts.length = 0;
    yield* put({
      workspaces: [
        {
          id: "solo",
          name: "Solo",
          kind: "solo",
          updatedAt: "2100-01-01T00:00:00Z",
          projectKeys: [`path:${environmentId}:/project`],
        },
      ],
    });
    yield* saveDesignations("solo", {
      main: role === "globalOrchestrator" ? threadId : null,
      projects: role === "projectOrchestrator" ? { [shell.projectId]: threadId } : {},
    });
    yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
    yield* (yield* memoryAccess(threadId, environmentId)).open((store) => {
      for (const note of [
        {
          key: "deploy",
          text: "Deploy with the staging script.",
          kind: "project",
          scope: "project",
        },
        {
          key: "dotfiles",
          text: "Dotfiles live in the home repo.",
          kind: "reference",
          scope: "personal",
        },
        { key: "plain", text: "Answer in plain language.", kind: "feedback", scope: "personal" },
      ] as const) {
        store.propose({ ...note, source: "chat" });
        store.review(note.key, store.list(true).find((n) => n.key === note.key)!.version, {
          kind: "confirm",
        });
      }
    });
  });

const noChat = { deliver: () => Effect.succeed([]) };
const hookText = Effect.gen(function* () {
  const hook = yield* setupIndexHook(noChat);
  return (yield* hook(threadId, RunId.make("run-1"), MessageId.make("m1")))
    .map((n) => n.text)
    .join("\n");
});

const table: ReadonlyArray<{
  role: MemoryRole;
  value: MemoryScope | null;
  resolved: MemoryScope;
  sees: ReadonlyArray<string>;
  writes: "project" | "personal" | null;
}> = [
  { role: "ordinary", value: null, resolved: "chat", sees: [], writes: null },
  { role: "ordinary", value: "off", resolved: "off", sees: [], writes: null },
  {
    role: "ordinary",
    value: "project",
    resolved: "project",
    sees: ["deploy", "plain"],
    writes: "project",
  },
  {
    role: "ordinary",
    value: "global",
    resolved: "global",
    sees: ["dotfiles", "plain"],
    writes: "personal",
  },
  {
    role: "projectOrchestrator",
    value: null,
    resolved: "project",
    sees: ["deploy", "plain"],
    writes: "project",
  },
  { role: "projectOrchestrator", value: "chat", resolved: "chat", sees: [], writes: null },
  {
    role: "globalOrchestrator",
    value: null,
    resolved: "global",
    sees: ["dotfiles", "plain"],
    writes: "personal",
  },
  {
    role: "globalOrchestrator",
    value: "project",
    resolved: "project",
    sees: ["deploy", "plain"],
    writes: "project",
  },
];

it.effect.each(table)(
  "$role on $value: reads $sees and proposes to $writes",
  ({ role, value, resolved, sees, writes }) =>
    Effect.gen(function* () {
      yield* world(role);
      if (value !== null) yield* saveThreadMemory(threadId, value);
      const scope = yield* agentMemoryScope(threadId, environmentId);
      expect(scope).toEqual({ value: resolved, role });
      // The five memory tools are offered exactly when the value reads notes.
      expect(notesFor(scope.value) !== undefined).toBe(writes !== null);
      const text = yield* hookText;
      for (const key of ["deploy", "dotfiles", "plain"])
        expect(text.includes(`"key":"${key}"`), key).toBe(sees.includes(key));
      expect(text.includes(standingRulesLabel)).toBe(resolved === "project");
      const access = yield* agentAccess(threadId, environmentId);
      if (writes === null) {
        expect(yield* Effect.flip(access.open((store) => store.list(false)))).toMatchObject({
          code: "capability_denied",
        });
        return;
      }
      const forced = access.notes === "global" ? "personal" : "project";
      expect(forced).toBe(writes);
    }).pipe(Effect.provide(layers)),
);

it.effect("writes chat memory every third material turn and delivers it once after a switch", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* setupChatMemory;
    const chats = chatMemory(yield* chatMemoryDir);
    yield* chat.afterTurn(turn(1, [{ type: "file_change" }]));
    yield* chat.afterTurn(turn(2, [{ type: "assistant_message", text: "Done." }]));
    yield* chat.afterTurn(turn(3, [{ type: "command_execution" }]));
    expect(summaries).toEqual([]);
    yield* chat.afterTurn(turn(4, [{ type: "assistant_message", text: "Plan:\n- step" }]));
    expect(summaries).toEqual(["summary 1"]);
    expect(chats.read(threadId)).toMatchObject({ pendingTurns: 0, turnOrdinal: 4 });
    expect(chats.read(threadId)!.text).toContain("Goal: summary 1");

    // Before any switch or compaction the provider already has the whole chat.
    expect(yield* chat.deliver(threadId, RunId.make("run-5"), 0)).toEqual([]);
    // One more material turn makes the row stale, so the switch refreshes it first.
    yield* chat.afterTurn(turn(5, [{ type: "file_change" }]));
    runs.push({
      id: RunId.make("run-6"),
      ordinal: 6,
      providerInstanceId: "claudeAgent",
      status: "running",
    });
    const first = yield* chat.deliver(threadId, RunId.make("run-6"), 61);
    expect(summaries).toEqual(["summary 1", "summary 2"]);
    expect(first).toMatchObject([
      { key: "banneret_memory_chat_61", text: expect.stringContaining("Goal: summary 2") },
    ]);
    // The refresh used the provider of the turn before, with only what that provider saw.
    expect(prompts.at(-1)).toContain("Ask 5 on codex");
    expect(prompts.at(-1)).not.toContain("on claudeAgent");
    // The same epoch delivers the same text under the same key, so the provider skips it.
    expect(yield* chat.deliver(threadId, RunId.make("run-6"), 61)).toEqual(first);
    expect(summaries).toHaveLength(2);
    expect(chat.hasSummary(threadId)).toBe(true);

    // Off writes and delivers nothing.
    yield* saveThreadMemory(threadId, "off");
    yield* chat.afterTurn(turn(7, [{ type: "file_change" }]));
    expect(yield* chat.deliver(threadId, RunId.make("run-8"), 80)).toEqual([]);
    expect(chats.read(threadId)!.pendingTurns).toBe(0);
  }).pipe(Effect.provide(layers)),
);

it.effect("gives a guest-shared thread no chat memory, and removes it with the thread", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* setupChatMemory;
    const chats = chatMemory(yield* chatMemoryDir);
    guestShare = true;
    for (const n of [1, 2, 3]) yield* chat.afterTurn(turn(n, [{ type: "file_change" }]));
    expect(chats.read(threadId)).toBeNull();
    guestShare = false;
    for (const n of [4, 5, 6]) yield* chat.afterTurn(turn(n, [{ type: "file_change" }]));
    expect(chats.read(threadId)?.text).toContain("summary 1");
    yield* saveThreadMemory(threadId, "global");
    yield* forgetDeletedThread({
      type: "thread.deleted",
      id: EventId.make("deleted"),
      threadId,
      occurredAt: updatedAt,
      payload: {},
    } as unknown as OrchestrationV2DomainEvent);
    expect(chats.read(threadId)).toBeNull();
    expect(yield* agentMemoryScope(threadId, environmentId)).toMatchObject({ value: "chat" });
  }).pipe(Effect.provide(layers)),
);

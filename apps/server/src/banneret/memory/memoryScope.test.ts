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
import * as ServerSettings from "../../serverSettings.ts";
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
import { skillCatalog } from "../skills/catalog.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { capturedScope } from "./capture.ts";
import { workflowHandlers } from "./workflowHandlers.ts";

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
/** Runs inside the summary model call, to stand in for something that happens meanwhile. */
let duringSummary: (() => void) | undefined;

const turn = (
  n: number,
  items: ReadonlyArray<Omit<Item, "runId" | "ordinal" | "status">>,
  provider = "codex",
) => {
  const id = RunId.make(`run-${n}`);
  runs.push({ id, ordinal: n, providerInstanceId: provider, status: "completed" });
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
    payload: { id, ordinal: n, status: "completed", providerInstanceId: provider },
  } as unknown as OrchestrationV2DomainEvent;
};

/** A run's start, then its completion: chat memory records eligibility at both. */
const play = <R>(
  chat: { afterTurn: (event: OrchestrationV2DomainEvent) => Effect.Effect<void, never, R> },
  done: OrchestrationV2DomainEvent,
) => Effect.andThen(chat.afterTurn(started(done)), chat.afterTurn(done));
const started = (done: OrchestrationV2DomainEvent) =>
  ({
    ...done,
    type: "run.created",
    payload: { ...(done as { payload: object }).payload, status: "running" },
  }) as unknown as OrchestrationV2DomainEvent;

/** The thread's own tool switches (upstream's per-thread skills). */
let skillSwitches: Readonly<Record<string, boolean>> | undefined;

const layers = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  ServerSettings.layerTest(),
  Layer.mock(ThreadManagementService)({
    getThreadShell: () =>
      Effect.succeed(
        skillSwitches === undefined
          ? shell
          : { ...shell, toolOverrides: { skills: skillSwitches } },
      ),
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
              duringSummary?.();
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
  Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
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
    duringSummary = undefined;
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
    yield* play(chat, turn(1, [{ type: "file_change" }]));
    yield* play(chat, turn(2, [{ type: "assistant_message", text: "Done." }]));
    yield* play(chat, turn(3, [{ type: "command_execution" }]));
    expect(summaries).toEqual([]);
    yield* play(chat, turn(4, [{ type: "assistant_message", text: "Plan:\n- step" }]));
    expect(summaries).toEqual(["summary 1"]);
    expect(chats.read(threadId)).toMatchObject({ pendingTurns: 0, turnOrdinal: 4 });
    expect(chats.read(threadId)!.text).toContain("Goal: summary 1");

    // Before any switch or compaction the provider already has the whole chat.
    expect(yield* chat.deliver(threadId, RunId.make("run-5"), 0)).toEqual([]);
    // One more material turn makes the row stale, so the switch refreshes it first.
    yield* play(chat, turn(5, [{ type: "file_change" }]));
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
    yield* play(chat, turn(7, [{ type: "file_change" }]));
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
    for (const n of [1, 2, 3]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    expect(chats.read(threadId)).toBeNull();
    guestShare = false;
    for (const n of [4, 5, 6]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    expect(chats.read(threadId)?.text).toContain("summary 1");
    // The summary reads only the turns that finished while the chat could have memory.
    expect(prompts.at(-1)).toContain("Ask 4 on codex");
    for (const n of [1, 2, 3]) expect(prompts.at(-1)).not.toContain(`Ask ${n} on`);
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

const skill = (name: string) => `---\nname: ${name}\ndescription: The ${name} steps.\n---\nDo it.`;

it.effect.each([
  { value: "off", stored: [] },
  { value: "chat", stored: [] },
  { value: "project", stored: ["team-release"] },
  { value: "global", stored: ["home-routine"] },
] as const)("lists stored skills only as $value allows: $stored", ({ value, stored }) =>
  Effect.gen(function* () {
    yield* world("ordinary");
    yield* (yield* memoryAccess(threadId, environmentId)).open((store) => {
      for (const [name, scope] of [
        ["team-release", "project"],
        ["home-routine", "personal"],
      ] as const) {
        const { key } = store.proposeSkill(skill(name), scope, "test");
        store.review(String(key), store.list(true).find((n) => n.key === key)!.version, {
          kind: "confirm",
        });
      }
    });
    yield* saveThreadMemory(threadId, value);
    const catalog = yield* skillCatalog(threadId, environmentId);
    const notes = [...catalog.skills.values()].filter((s) => s.key !== undefined);
    expect(notes.map((s) => s.name)).toEqual(stored);
    // The person's own screen still sees every stored skill.
    const person = yield* skillCatalog(threadId, environmentId, { person: true });
    expect(
      [...person.skills.values()]
        .filter((s) => s.key)
        .map((s) => s.name)
        .toSorted(),
    ).toEqual(["home-routine", "team-release"]);
  }).pipe(Effect.provide(layers)),
);

it.effect("leaves out a skill the thread's tool switches turn off", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    yield* (yield* memoryAccess(threadId, environmentId)).open((store) => {
      const { key } = store.proposeSkill(skill("home-routine"), "personal", "test");
      store.review(String(key), store.list(true).find((n) => n.key === key)!.version, {
        kind: "confirm",
      });
    });
    yield* saveThreadMemory(threadId, "global");
    skillSwitches = { "Home-Routine": false };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        skillSwitches = undefined;
      }),
    );
    const catalog = yield* skillCatalog(threadId, environmentId);
    expect([...catalog.skills.keys()]).not.toContain("home-routine");
    // The person's own screen still lists it.
    const person = yield* skillCatalog(threadId, environmentId, { person: true });
    expect([...person.skills.keys()]).toContain("home-routine");
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("builds on a summary only from the same provider, or one delivered to it", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* setupChatMemory;
    for (const n of [1, 2, 3]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    expect(summaries).toEqual(["summary 1"]);
    // Another provider that was never handed the codex summary starts fresh from its own turns.
    for (const n of [4, 5, 6]) yield* play(chat, turn(n, [{ type: "file_change" }], "claudeAgent"));
    expect(summaries).toHaveLength(2);
    expect(prompts.at(-1)).toContain("Ask 4 on claudeAgent");
    expect(prompts.at(-1)).not.toContain("summary 1");
    expect(prompts.at(-1)).not.toContain("on codex");
    // Once a summary is delivered to a provider, that provider may build on it.
    runs.push({
      id: RunId.make("run-7"),
      ordinal: 7,
      providerInstanceId: "codex",
      status: "running",
    });
    expect(yield* chat.deliver(threadId, RunId.make("run-7"), 71)).toMatchObject([
      { text: expect.stringContaining("summary 2") },
    ]);
    runs.pop();
    for (const n of [7, 8, 9]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    expect(prompts.at(-1)).toContain("summary 2");
  }).pipe(Effect.provide(layers)),
);

it.effect("discards a summary that finishes after a hand-off to another provider", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* setupChatMemory;
    const chats = chatMemory(yield* chatMemoryDir);
    for (const n of [1, 2, 3]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    expect(chats.read(threadId)!.text).toContain("summary 1");
    yield* play(chat, turn(4, [{ type: "file_change" }]));
    yield* play(chat, turn(5, [{ type: "file_change" }]));
    // While codex summarises turn 6, the chat hands off to Claude, which gets summary 1.
    duringSummary = () => {
      duringSummary = undefined;
      chats.deliver(threadId, 7, "claudeAgent");
    };
    yield* play(chat, turn(6, [{ type: "file_change" }]));
    expect(summaries).toEqual(["summary 1", "summary 2"]);
    expect(chats.read(threadId)).toMatchObject({
      deliveredInstance: "claudeAgent",
      text: expect.stringContaining("summary 1"),
    });
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "excludes a run that started guest-shared, even if the share ended before it finished",
  () =>
    Effect.gen(function* () {
      yield* world("ordinary");
      const chat = yield* setupChatMemory;
      guestShare = true;
      const first = turn(1, [{ type: "file_change" }]);
      yield* chat.afterTurn(started(first));
      guestShare = false;
      yield* chat.afterTurn(first);
      for (const n of [2, 3, 4]) yield* play(chat, turn(n, [{ type: "file_change" }]));
      expect(prompts.at(-1)).toContain("Ask 2 on codex");
      expect(prompts.at(-1)).not.toContain("Ask 1 on");
    }).pipe(Effect.provide(layers)),
);

it.effect("queues an ordinary chat's captured correction where a + global review can name it", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    const ordinary = ThreadId.make("ordinary-chat");
    const access = yield* memoryAccess(ordinary, environmentId);
    expect(access.orchestrator).toBe(false);
    yield* access.open((store) =>
      store.capture(ordinary, [
        {
          kind: "feedback",
          text: "Always run the linter before pushing.",
          source: "m1",
          scope: capturedScope("feedback", access.orchestrator && !access.main),
        },
      ]),
    );
    expect(yield* agentMemoryScope(threadId, environmentId)).toMatchObject({ value: "global" });
    const { report } = yield* workflowHandlers["memory.workflow"]({ threadId, action: "run" });
    expect(report?.proposalKey).toMatch(/^captured-/);
    expect(report).not.toHaveProperty("paused");
  }).pipe(Effect.provide(layers)),
);

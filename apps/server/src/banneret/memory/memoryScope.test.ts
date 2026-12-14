import { FetchHttpClient } from "effect/http";
// oxlint-disable effecttsgo/node-builtin-import -- isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  MEMORY_BUDGET_WS_METHOD,
  MEMORY_MODELS_WS_METHOD,
  MEMORY_ROUNDUP_WS_METHOD,
  ProviderInstanceId,
  MemoryBudgetResult,
  MemoryModelsView,
  MemoryRoundupView,
  RunId,
  ThreadId,
  type MemoryRole,
  type MemoryBoxes,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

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
import { memoryAccess, personalStoreName } from "./access.ts";
import { memoryChipRpcHandlers } from "./memoryChip.ts";
import { isVerifiedPersonSession } from "../personSession.ts";
import { agentAccess, agentMemoryBoxes, readsNotes } from "./agentAccess.ts";
import { chooseProposalBox, inNoteLayer, searchLayers } from "./layers.ts";
import { chatMemory } from "./chatMemory.ts";
import { chatMemoryDir, forgetDeletedThread, setupChatMemory } from "./chatSummary.ts";
import { setupIndexHook } from "./indexDelivery.ts";
import { memorySettingsHandlers } from "./settings.ts";
import { standingRulesLabel, withNotes, type NoteStore, type Proposal } from "./store.ts";
import { scanMemory } from "./files.ts";
import { rpcHandlers, sessionHandlers } from "../lease/LeaseService.ts";
import { funnelRoute } from "./funnel.ts";
import { skillCatalog } from "../skills/catalog.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { capturedScope } from "./capture.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import { setupMemoryModels } from "./memoryModelAccess.ts";
import { memoryModelsView, setMemoryModels } from "./memoryModels.ts";
import { workflowHandlers } from "./workflowHandlers.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  deviceConfirmation: true,
}));

const environmentId = EnvironmentId.make("scope-test");
const threadId = ThreadId.make("scope-chat");
const shell = liveThreadShell(threadId);
const updatedAt = DateTime.makeUnsafe("2100-01-01T00:00:00Z");

type Item = { type: string; runId: RunId; ordinal: number; status: string; text?: string };
let runs: Array<{ id: RunId; ordinal: number; providerInstanceId: string; status: string }> = [];
let turnItems: Item[] = [];
let guestShare = false;
/** The turn the thread is running, when a test starts one. */
let running: { id: RunId; userMessageId: string; providerInstanceId: string } | null = null;
const summaries: string[] = [];
const prompts: string[] = [];
/** The provider instance and model each summary was asked of. */
const askedOf: string[] = [];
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
      Effect.succeed({
        ...shell,
        activeRunId: running?.id ?? null,
        ...(skillSwitches === undefined ? {} : { toolOverrides: { skills: skillSwitches } }),
      }),
    getThreadRecords: () =>
      Effect.succeed({
        ...idleThreadProjection(shell),
        runs: running ? [...runs, running] : runs,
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
    getInstance: (instanceId) =>
      Effect.succeed({
        instanceId,
        snapshot: {
          getSnapshot: Effect.succeed({
            driver: instanceId === "claudeAgent" ? "claudeAgent" : "codex",
            enabled: instanceId !== "switched-off",
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
          }),
        },
        textGeneration: {
          runStructured: (request: {
            prompt: string;
            modelSelection: { instanceId: string; model: string };
          }) =>
            Effect.sync(() => {
              duringSummary?.();
              askedOf.push(`${request.modelSelection.instanceId}:${request.modelSelection.model}`);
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
).pipe(
  (base) => TextGenerators.layer.pipe(Layer.provideMerge(base)),
  Layer.provideMerge(Layer.merge(NodeServices.layer, FetchHttpClient.layer)),
  Layer.provideMerge(NodeCrypto.layer),
);

/** Chat memory with the memory models behind it, as the watcher sets them up. */
const chatWithModels = Effect.andThen(setupMemoryModels, setupChatMemory);

/** A Solo workspace, the thread in `role`, a project fact, a workspace fact and a Personal rule. */
const world = (role: MemoryRole) =>
  Effect.gen(function* () {
    runs = [];
    turnItems = [];
    guestShare = false;
    running = null;
    duringSummary = undefined;
    summaries.length = 0;
    prompts.length = 0;
    askedOf.length = 0;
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
    const access = yield* memoryAccess(threadId, environmentId);
    const confirm = (store: NoteStore, note: Proposal) => {
      store.propose(note);
      store.review(note.key, store.list(true).find((n) => n.key === note.key)!.version, {
        kind: "confirm",
      });
    };
    yield* access.open((store) => {
      confirm(store, {
        key: "deploy",
        text: "Deploy with the staging script.",
        kind: "project",
        scope: "project",
        source: "chat",
      });
      confirm(store, {
        key: "dotfiles",
        text: "Dotfiles live in the home repo.",
        kind: "reference",
        scope: "workspace",
        source: "chat",
      });
    });
    yield* access.openPersonal(
      (store) =>
        confirm(store, {
          key: "plain",
          text: "Answer in plain language.",
          kind: "feedback",
          scope: "personal",
          source: "chat",
        }),
      undefined,
      false,
    );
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
  boxes: MemoryBoxes | null;
  resolved: MemoryBoxes;
  sees: ReadonlyArray<string>;
}> = [
  { role: "ordinary", boxes: null, resolved: ["chat"], sees: [] },
  { role: "ordinary", boxes: [], resolved: [], sees: [] },
  // Project only: project notes, and no standing rules, no workspace notes, no chat summary.
  { role: "ordinary", boxes: ["project"], resolved: ["project"], sees: ["deploy"] },
  { role: "ordinary", boxes: ["workspace"], resolved: ["workspace"], sees: ["dotfiles"] },
  // Personal delivers the standing rules, and nothing else.
  { role: "ordinary", boxes: ["personal"], resolved: ["personal"], sees: ["plain"] },
  {
    role: "ordinary",
    boxes: ["chat", "project", "workspace", "personal"],
    resolved: ["chat", "project", "workspace", "personal"],
    sees: ["deploy", "dotfiles", "plain"],
  },
  {
    role: "projectOrchestrator",
    boxes: null,
    resolved: ["chat", "project", "personal"],
    sees: ["deploy", "plain"],
  },
  { role: "projectOrchestrator", boxes: ["chat"], resolved: ["chat"], sees: [] },
  {
    role: "globalOrchestrator",
    boxes: null,
    resolved: ["chat", "workspace", "personal"],
    sees: ["dotfiles", "plain"],
  },
  {
    role: "globalOrchestrator",
    boxes: ["project"],
    resolved: ["project"],
    sees: ["deploy"],
  },
];

it.effect.each(table)(
  "$role with $boxes: ticks $resolved and reads $sees",
  ({ role, boxes, resolved, sees }) =>
    Effect.gen(function* () {
      yield* world(role);
      if (boxes !== null) yield* saveThreadMemory(threadId, boxes);
      const scope = yield* agentMemoryBoxes(threadId, environmentId);
      expect(scope).toEqual({ boxes: resolved, role });
      // The memory tools are offered exactly when a note box is ticked.
      const text = yield* hookText;
      for (const key of ["deploy", "dotfiles", "plain"])
        expect(text.includes(`"key":"${key}"`), key).toBe(sees.includes(key));
      // The standing rules are labelled, and only Personal brings them.
      expect(text.includes(standingRulesLabel)).toBe(resolved.includes("personal"));
      const access = yield* agentAccess(threadId, environmentId);
      expect(readsNotes(scope.boxes)).toBe(sees.length > 0);
      if (!resolved.includes("project") && !resolved.includes("workspace"))
        expect(yield* Effect.flip(access.open((store) => store.list(false)))).toMatchObject({
          code: "capability_denied",
        });
      if (!resolved.includes("personal"))
        expect(yield* Effect.flip(access.openPersonal((store) => store.list(false)))).toMatchObject(
          { code: "capability_denied" },
        );
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("reserves room for Personal standing rules when workspace excerpts fill the prompt", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    yield* saveThreadMemory(threadId, ["workspace", "personal"]);
    const access = yield* memoryAccess(threadId, environmentId);
    yield* access.open((store) => {
      for (let i = 0; i < 48; i++)
        store.addNote({
          key: "group-" + i,
          text: "Group " + i + " " + "語".repeat(100),
          kind: "reference",
          scope: "workspace",
        });
    });
    const text = yield* hookText;
    expect(text).toContain("Answer in plain language.");
    expect(text).toContain('"key":"group-');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(6144);
    const { memory } = yield* rpcHandlers["memory.chatFollows"]({ threadId });
    expect(memory.rules.map((rule) => rule.key)).toContain("plain");
    expect(memory.omitted).toBe(50 - (text.match(/"key":/g)?.length ?? 0));
    expect(memory.omitted).toBeGreaterThan(0);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it("refuses a proposal for any box that is not ticked, and names the ticked ones", () => {
  expect(chooseProposalBox(["chat", "project"], "personal")).toEqual({
    refused: expect.stringContaining("Personal is not ticked for this chat"),
  });
  expect(chooseProposalBox(["chat", "project"], "workspace")).toEqual({
    refused: expect.stringContaining("Ticked note boxes: Project."),
  });
  expect(chooseProposalBox(["chat", "project"], "project")).toEqual({ box: "project" });
  // With one note box ticked, it is used; with several, the agent must name one.
  expect(chooseProposalBox(["chat", "personal"], undefined)).toEqual({ box: "personal" });
  expect(chooseProposalBox(["project", "workspace"], undefined)).toEqual({
    refused: expect.stringContaining("Name the box"),
  });
  // Nothing ticked: nowhere to propose.
  expect(chooseProposalBox(["chat"], "project")).toEqual({
    refused: expect.stringContaining("Ticked note boxes: none."),
  });
});

it.effect(
  "keeps Personal notes in a store of their own, away from the workspace and its copies",
  () =>
    Effect.gen(function* () {
      yield* world("ordinary");
      const access = yield* memoryAccess(threadId, environmentId);
      // The Personal rule is in the Personal store only.
      expect(yield* access.open((store) => store.list(false).map((note) => note.key))).toEqual(
        expect.not.arrayContaining(["plain"]),
      );
      expect(
        yield* access.openPersonal(
          (store) => store.list(false).map((note) => note.key),
          undefined,
          false,
        ),
      ).toEqual(["plain"]);
      // Every relay-copy and git-copy path reads the workspace store's file, so it holds nothing personal.
      const copied = yield* access.open((store) =>
        store.list(false).filter((note) => note.scope === "workspace"),
      );
      expect(copied.map((note) => note.key)).toEqual(["dotfiles"]);
      // A workspace under a company is no different: the Personal file is not keyed by a login.
      expect(personalStoreName).toBe("personal.sqlite");
      expect(access.storeId).not.toBe("personal");
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("follows the most specific box on a key held in two, and flags it in the thread", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    const access = yield* memoryAccess(threadId, environmentId);
    // The workspace and the person both hold "dotfiles", and disagree.
    yield* access.openPersonal(
      (store) => {
        store.propose({
          key: "dotfiles",
          text: "Dotfiles live in a private repo.",
          kind: "reference",
          scope: "personal",
          source: "chat",
        });
        store.review("dotfiles", store.list(true).find((n) => n.key === "dotfiles")!.version, {
          kind: "confirm",
        });
      },
      undefined,
      false,
    );
    const text = yield* hookText;
    // The workspace's note is delivered and the Personal one is not: workspace outranks personal.
    expect(text.match(/"key":"dotfiles"/g)).toHaveLength(1);
    expect(text).toContain("home repo");
    expect(text).not.toContain("private repo");
    const agent = yield* agentAccess(threadId, environmentId);
    const cards = yield* agent.open((store) => store.layerConflicts(threadId));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      a: { key: "dotfiles", layer: "workspace" },
      b: { key: "dotfiles", layer: "personal" },
    });
    // The Personal note is a local reference only: its text is never copied into the workspace's store.
    expect(cards[0]!.b).toMatchObject({ text: "", source: "" });
    expect(JSON.stringify(cards)).not.toContain("private repo");
    // The hook runs every turn, and the thread still has one card.
    yield* hookText;
    expect(yield* agent.open((store) => store.layerConflicts(threadId))).toHaveLength(1);
    // The person's choice overrides the default, and settles the card.
    yield* access.open((store) =>
      store.reviewInChat(
        "dotfiles",
        cards[0]!.a.version,
        { kind: "resolveConflict", id: cards[0]!.id, choice: "keepB" },
        threadId,
        false,
        false,
      ),
    );
    const settled = yield* hookText;
    expect(settled).toContain("private repo");
    expect(settled).not.toContain("home repo");
    expect(yield* agent.open((store) => store.layerConflicts(threadId))).toHaveLength(0);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("writes chat memory every third material turn and delivers it once after a switch", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* chatWithModels;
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

    // Off (no box ticked) writes and delivers nothing. This chat is its own box.
    yield* saveThreadMemory(threadId, []);
    yield* play(chat, turn(7, [{ type: "file_change" }]));
    expect(yield* chat.deliver(threadId, RunId.make("run-8"), 80)).toEqual([]);
    expect(chats.read(threadId)!.pendingTurns).toBe(0);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("writes the summary with the listed memory model, never the chat's own", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* chatWithModels;
    const chats = chatMemory(yield* chatMemoryDir);
    yield* setMemoryModels({
      entries: [
        { instanceId: ProviderInstanceId.make("switched-off"), model: "first" },
        { instanceId: ProviderInstanceId.make("codex-memory"), model: "second" },
      ],
      sameProviderOnly: true,
    });
    for (const n of [1, 2, 3]) yield* play(chat, turn(n, [{ type: "file_change" }]));
    // The first entry cannot answer, so the next one writes it.
    expect(askedOf).toEqual(["codex-memory:second"]);
    expect(chats.read(threadId)).toMatchObject({ provider: "codex", writer: "codex" });
    // With Same provider only on, a Claude chat's text never goes to a Codex entry.
    for (const n of [4, 5, 6]) yield* play(chat, turn(n, [{ type: "file_change" }], "claudeAgent"));
    expect(askedOf).toHaveLength(1);
    expect((yield* memoryModelsView(undefined)).warning?.text).toContain("memory work is skipped");
    // The person allows it, and the same turns are summarised.
    yield* setMemoryModels({
      entries: [{ instanceId: ProviderInstanceId.make("codex-memory"), model: "second" }],
      sameProviderOnly: false,
    });
    yield* play(chat, turn(7, [{ type: "file_change" }], "claudeAgent"));
    expect(askedOf).toEqual(["codex-memory:second", "codex-memory:second"]);
    expect(prompts.at(-1)).toContain("Ask 7 on claudeAgent");
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("gives a guest-shared thread no chat memory, and removes it with the thread", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* chatWithModels;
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
    yield* saveThreadMemory(threadId, ["chat", "workspace"]);
    yield* forgetDeletedThread({
      type: "thread.deleted",
      id: EventId.make("deleted"),
      threadId,
      occurredAt: updatedAt,
      payload: {},
    } as unknown as OrchestrationV2DomainEvent);
    expect(chats.read(threadId)).toBeNull();
    expect(yield* agentMemoryBoxes(threadId, environmentId)).toMatchObject({ boxes: ["chat"] });
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

const skill = (name: string) => `---\nname: ${name}\ndescription: The ${name} steps.\n---\nDo it.`;

it.effect.each([
  { boxes: [], stored: [] },
  { boxes: ["chat"], stored: [] },
  { boxes: ["project"], stored: ["team-release"] },
  { boxes: ["workspace"], stored: ["home-routine"] },
  { boxes: ["personal"], stored: ["my-habit"] },
  { boxes: ["workspace", "personal"], stored: ["my-habit", "home-routine"] },
] as const)("lists stored skills only as $boxes allows: $stored", ({ boxes, stored }) =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const access = yield* memoryAccess(threadId, environmentId);
    const confirmSkill = (store: NoteStore, name: string, scope: Proposal["scope"]) => {
      const { key } = store.proposeSkill(skill(name), scope, "test");
      store.review(String(key), store.list(true).find((n) => n.key === key)!.version, {
        kind: "confirm",
      });
    };
    yield* access.open((store) => {
      confirmSkill(store, "team-release", "project");
      confirmSkill(store, "home-routine", "workspace");
    });
    yield* access.openPersonal(
      (store) => confirmSkill(store, "my-habit", "personal"),
      undefined,
      false,
    );
    yield* saveThreadMemory(threadId, boxes);
    const catalog = yield* skillCatalog(threadId, environmentId);
    const notes = [...catalog.skills.values()].filter((s) => s.key !== undefined);
    expect(notes.map((s) => s.name).toSorted()).toEqual([...stored].toSorted());
    // The person's own screen still sees every stored skill.
    const person = yield* skillCatalog(threadId, environmentId, { person: true });
    expect(
      [...person.skills.values()]
        .filter((s) => s.key)
        .map((s) => s.name)
        .toSorted(),
    ).toEqual(["home-routine", "my-habit", "team-release"]);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("leaves out a skill the thread's tool switches turn off", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    yield* (yield* memoryAccess(threadId, environmentId)).open((store) => {
      const { key } = store.proposeSkill(skill("home-routine"), "workspace", "test");
      store.review(String(key), store.list(true).find((n) => n.key === key)!.version, {
        kind: "confirm",
      });
    });
    yield* saveThreadMemory(threadId, ["chat", "workspace"]);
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
  }).pipe(Effect.scoped, Effect.provide(layers), withCompanyPolicy),
);

it.effect("builds on a summary only from the same provider, or one delivered to it", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* chatWithModels;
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
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("discards a summary that finishes after a hand-off to another provider", () =>
  Effect.gen(function* () {
    yield* world("ordinary");
    const chat = yield* chatWithModels;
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
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "excludes a run that started guest-shared, even if the share ended before it finished",
  () =>
    Effect.gen(function* () {
      yield* world("ordinary");
      const chat = yield* chatWithModels;
      guestShare = true;
      const first = turn(1, [{ type: "file_change" }]);
      yield* chat.afterTurn(started(first));
      guestShare = false;
      yield* chat.afterTurn(first);
      for (const n of [2, 3, 4]) yield* play(chat, turn(n, [{ type: "file_change" }]));
      expect(prompts.at(-1)).toContain("Ask 2 on codex");
      expect(prompts.at(-1)).not.toContain("Ask 1 on");
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "queues an ordinary chat's captured correction where a Workspace review can name it",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      const ordinary = ThreadId.make("ordinary-chat");
      const access = yield* memoryAccess(ordinary, environmentId);
      expect(access.orchestrator).toBe(false);
      // A captured note goes only to a ticked note box: preferences to the widest, facts to the narrowest.
      expect(capturedScope("feedback", ["chat", "project", "workspace", "personal"])).toBe(
        "personal",
      );
      expect(capturedScope("feedback", ["chat", "project"])).toBe("project");
      expect(capturedScope("project", ["workspace", "personal"])).toBe("workspace");
      expect(capturedScope("user", ["chat"])).toBeUndefined();
      yield* access.open((store) =>
        store.capture(ordinary, [
          {
            kind: "feedback",
            text: "Always run the linter before pushing.",
            source: "m1",
            scope: "workspace",
          },
        ]),
      );
      expect(yield* agentMemoryBoxes(threadId, environmentId)).toMatchObject({
        boxes: ["chat", "workspace", "personal"],
      });
      const { report } = yield* workflowHandlers["memory.workflow"]({ threadId, action: "run" });
      expect(report?.proposalKey).toMatch(/^captured-/);
      expect(report).not.toHaveProperty("paused");
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect.each(["chat-origin:handle:2", "agent-ask:ask1:delivery1"])(
  "keeps Personal out of a replay for %s when the run record is unavailable",
  (message) =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      const hook = yield* setupIndexHook(noChat);
      const notes = yield* hook(threadId, RunId.make("missing"), MessageId.make(message));
      const text = notes.map((note) => note.text).join("\n");
      expect(text).toContain('"key":"dotfiles"');
      expect(text).not.toContain('"key":"plain"');
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect.each([
  { message: "agent-ask:ask1:delivery1", relay: true },
  { message: "chat-dm:origin:handle:1", relay: true },
  { message: "chat-origin:handle:2", relay: true },
  { message: "message-from-the-person", relay: false },
])("a turn started by $message reads Personal: $relay is relay", ({ message, relay }) =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    running = { id: RunId.make("run-1"), userMessageId: message, providerInstanceId: "codex" };
    const { boxes } = yield* agentMemoryBoxes(threadId, environmentId);
    // The company relay's asks and answers never get the person's own notes, in any way they read.
    expect(boxes.includes("personal")).toBe(!relay);
    const text = yield* hookText;
    expect(text.includes('"key":"plain"')).toBe(!relay);
    expect(text.includes('"key":"dotfiles"')).toBe(true);
    const access = yield* agentAccess(threadId, environmentId);
    expect(access.personal).toBe(!relay);
    if (relay)
      expect(yield* Effect.flip(access.openPersonal((store) => store.list(false)))).toMatchObject({
        code: "capability_denied",
      });
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect.each(["edit Personal", "confirm Workspace"])(
  "uses the selected version to %s when both stores have the same key",
  (operation) =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      const access = yield* memoryAccess(threadId, environmentId);
      const key = "same-name";
      const add = (scope: "workspace" | "personal") => (store: NoteStore) =>
        store.propose({ key, text: "Original " + scope, kind: "feedback", scope, source: "chat" });
      yield* access.open(add("workspace"));
      yield* access.openPersonal(add("personal"), undefined, false);
      const list = () =>
        rpcHandlers["memory.list"]({ threadId, pendingOnly: false }).pipe(
          Effect.map((notes) => notes.filter((note) => note.key === key)),
        );
      const before = yield* list();
      expect(before).toHaveLength(2);
      const personal = before.find((note) => note.scope === "personal")!;
      const workspace = before.find((note) => note.scope === "workspace")!;
      if (operation === "edit Personal") {
        const edit = () =>
          rpcHandlers["memory.review"]({
            threadId,
            key,
            version: personal.version,
            action: { kind: "editConfirm", text: "Edited personal" },
          });
        yield* edit();
        yield* Effect.flip(edit());
        const edited = yield* list();
        expect(edited).toEqual(
          expect.arrayContaining([
            workspace,
            expect.objectContaining({
              scope: "personal",
              text: "Edited personal",
              trust: "confirmed",
            }),
          ]),
        );
        const version = edited.find((note) => note.scope === "personal")!.version;
        const gone = yield* rpcHandlers["memory.deleteNote"]({ threadId, key, version });
        expect(yield* list()).toEqual([workspace]);
        yield* rpcHandlers["memory.undoDelete"]({ threadId, undoId: gone.undoId });
        expect(yield* list()).toHaveLength(2);
      } else {
        const receipt = yield* rpcHandlers["memory.confirmProposals"]({
          threadId,
          notes: [{ key, version: workspace.version }],
        });
        expect(yield* list()).toEqual(
          expect.arrayContaining([
            personal,
            expect.objectContaining({ scope: "workspace", trust: "confirmed" }),
          ]),
        );
        yield* rpcHandlers["memory.confirmProposals"]({ threadId, confirmationId: receipt!.id });
        expect((yield* list()).every((note) => note.trust === "proposed")).toBe(true);
      }
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("reads and searches honour the person's choice on a key held in two boxes", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    const access = yield* memoryAccess(threadId, environmentId);
    yield* access.openPersonal(
      (store) => {
        store.propose({
          key: "dotfiles",
          text: "Dotfiles live in a private repo.",
          kind: "reference",
          scope: "personal",
          source: "chat",
        });
      },
      undefined,
      false,
    );
    const agent = yield* agentAccess(threadId, environmentId);
    const read = () =>
      inNoteLayer(agent, "dotfiles", (store) => String(store.read("dotfiles").text));
    const search = (query = "Dotfiles") =>
      searchLayers(agent, query, { thread: "t" }).pipe(
        Effect.map((found) => found.map((note) => String(note.text))),
      );
    // Search includes proposals too. A proposal must not shadow the workspace rule.
    expect(yield* search()).toEqual([expect.stringContaining("home repo")]);
    expect(yield* search("private repo")).toEqual([]);
    yield* access.openPersonal(
      (store) => {
        store.review("dotfiles", store.list(true).find((n) => n.key === "dotfiles")!.version, {
          kind: "confirm",
        });
      },
      undefined,
      false,
    );
    // By default the more specific box wins: the workspace's note.
    expect(yield* read()).toContain("home repo");
    expect(yield* search()).toEqual([expect.stringContaining("home repo")]);
    expect(yield* search("private repo")).toEqual([]);
    // After the person chooses Personal, reads and searches follow it.
    yield* access.open((store) => store.settleLayers("dotfiles", "personal"));
    expect(yield* read()).toContain("private repo");
    expect(yield* search()).toEqual([expect.stringContaining("private repo")]);
    expect(yield* search("home repo")).toEqual([]);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "shows a card for a key held in two boxes only while both are ticked, reading Personal at display",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      const access = yield* memoryAccess(threadId, environmentId);
      yield* access.openPersonal(
        (store) => {
          store.propose({
            key: "dotfiles",
            text: "Dotfiles live in a private repo.",
            kind: "reference",
            scope: "personal",
            source: "chat",
          });
          store.review("dotfiles", store.list(true).find((n) => n.key === "dotfiles")!.version, {
            kind: "confirm",
          });
        },
        undefined,
        false,
      );
      yield* hookText;
      const summary = yield* rpcHandlers["memory.summary"]({ threadId });
      expect(summary?.layerConflicts).toHaveLength(1);
      // The Personal text arrives from the Personal store at display time.
      expect(summary?.layerConflicts?.[0]?.b.text).toContain("private repo");
      expect(
        JSON.stringify(yield* access.open((store) => store.layerConflicts(threadId))),
      ).not.toContain("private repo");
      // With Personal unticked, no summary returns the Personal note.
      yield* saveThreadMemory(threadId, ["chat", "workspace"]);
      const after = yield* rpcHandlers["memory.summary"]({ threadId });
      expect(JSON.stringify(after)).not.toContain("private repo");
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it("imports a note marked personal into the Personal store only, never another box", () => {
  const note = "---\nkey: habit\nkind: user\nscope: personal\n---\nPrefer small patches.";
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "import-personal-"));
  try {
    const file = NodePath.join(dir, "workspace.sqlite");
    const own = NodePath.join(dir, "personal.sqlite");
    const shared = withNotes(file, "app", 1, (store) => ({
      result: store.importFile("habit.md", note, "batch"),
      notes: store.list(false).map((n) => n.key),
    }));
    expect(shared.result).toMatchObject({ proposed: 0 });
    expect(shared.notes).toEqual([]);
    const mine = withNotes(
      own,
      "",
      1,
      (store) => ({
        result: store.importFile(
          "habit.md",
          note,
          "batch",
          undefined,
          (scope) => scope === "personal",
        ),
        notes: store.list(false).map((n) => [n.key, n.scope]),
      }),
      undefined,
      true,
      scanMemory,
      undefined,
      true,
    );
    expect(mine.result).toMatchObject({ proposed: 1 });
    expect(mine.notes).toEqual([["habit", "personal"]]);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it.effect("a capture writes only where the boxes allow when it writes, not when it started", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    // Personal was ticked when the model started; by the time it writes it is gone.
    expect(capturedScope("feedback", ["chat", "workspace", "personal"])).toBe("personal");
    yield* saveThreadMemory(threadId, ["chat", "workspace"]);
    const now = yield* agentMemoryBoxes(threadId, environmentId);
    expect(capturedScope("feedback", now.boxes)).toBe("workspace");
    yield* saveThreadMemory(threadId, ["chat"]);
    expect(
      capturedScope("feedback", (yield* agentMemoryBoxes(threadId, environmentId)).boxes),
    ).toBeUndefined();
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect.each([
  { name: "no orchestrator", designations: {}, expected: { kind: "none" } },
  {
    name: "only a main orchestrator",
    designations: { main: ThreadId.make("main-lead") },
    expected: { kind: "candidate", holder: "main-lead", step: { role: "chat" } },
  },
  {
    name: "a project orchestrator and a main",
    designations: { main: ThreadId.make("main-lead"), project: ThreadId.make("project-lead") },
    expected: { kind: "candidate", holder: "project-lead" },
  },
  {
    name: "the thread itself the main",
    designations: { main: threadId },
    expected: { kind: "own", step: { role: "main" } },
  },
  {
    name: "the thread itself the project's orchestrator",
    designations: { project: threadId },
    expected: { kind: "own", step: { role: "projectOrchestrator" } },
  },
])("routes a proposal with $name", ({ designations, expected }) =>
  Effect.gen(function* () {
    yield* world("ordinary");
    yield* saveDesignations("solo", {
      main: "main" in designations ? designations.main : null,
      projects: "project" in designations ? { [shell.projectId]: designations.project } : {},
    });
    expect(yield* funnelRoute(threadId, environmentId)).toMatchObject(expected);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "memory review, confirmation, restore and the dropped list need a server-verified person",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      // Whatever device type a client claims, only the roots the server gave count; a pairing waits for a confirmation.
      const as = (subject: string, deviceType = "desktop") =>
        sessionHandlers(
          { sessionId: "session-1" } as never,
          {
            listClientSessions: () =>
              Effect.succeed([{ current: true, subject, client: { deviceType } }]),
          } as never,
          // The check itself is tested in personSession.test.ts: here a root session that is not a bot counts.
          Effect.succeed(
            ["desktop-bootstrap", "administrative-bootstrap"].includes(subject) &&
              deviceType !== "bot",
          ),
        );
      const confirm = { threadId, notes: [{ key: "none", version: "v" }] };
      const review = { threadId, key: "none", version: "v", action: { kind: "confirm" as const } };
      for (const [subject, deviceType] of [
        ["cli-issued-session", "desktop"],
        ["mcp-client", "desktop"],
        ["peer-link:full-access", "mobile"],
        ["cli-issued-session", "bot"],
      ] as const)
        for (const call of [
          () => as(subject, deviceType)["memory.confirmProposals"](confirm),
          () => as(subject, deviceType)["memory.review"](review),
          () => as(subject, deviceType)["memory.restoreDropped"]({ threadId, key: "none" }),
          () => as(subject, deviceType)["memory.dropped"]({ threadId }),
        ])
          expect(yield* Effect.flip(call())).toMatchObject({
            detail: expect.stringContaining("Only a person"),
          });
      // A person's session reaches the real handler, which fails only because nothing is there to confirm.
      for (const subject of ["desktop-bootstrap"]) {
        const person = yield* Effect.flip(as(subject)["memory.review"](review));
        expect(JSON.stringify(person)).not.toContain("Only a person");
      }
      expect(yield* as("desktop-bootstrap")["memory.dropped"]({ threadId })).toEqual([]);
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "tells the client whether the session is a verified person's, and where the counts were read",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      yield* hookText;
      const as = (subject: string) =>
        sessionHandlers(
          { sessionId: "session-1" } as never,
          {
            listClientSessions: () =>
              Effect.succeed([{ current: true, subject, client: { deviceType: "desktop" } }]),
          } as never,
          // The check itself is tested in personSession.test.ts: here only the desktop launch counts.
          Effect.succeed(subject === "desktop-bootstrap"),
        );
      const person = yield* as("desktop-bootstrap")["memory.summary"]({ threadId });
      const agent = yield* as("cli-issued-session")["memory.summary"]({ threadId });
      expect(person).toMatchObject({ person: true, place: expect.stringContaining(":") });
      expect(agent).toMatchObject({ person: false });
      // The same place for both: it names the workspace store and the thread's project, from server state.
      expect(agent?.place).toBe(person?.place);
      const listed = yield* rpcHandlers["memory.list"]({ threadId, pendingOnly: false });
      expect(listed.length).toBeGreaterThan(0);
      for (const note of listed) expect(note.place).toBe(person?.place);
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

const encodeBudget = Schema.encodeSync(MemoryBudgetResult);
const encodeModels = Schema.encodeSync(MemoryModelsView);
const encodeRoundup = Schema.encodeSync(MemoryRoundupView);

it.effect("memory chip reads carry the server's person verdict on the wire", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    for (const [subject, expected] of [
      ["desktop-bootstrap", true],
      ["one-time-token", false],
    ] as const) {
      const session = { sessionId: "session-1" } as never;
      const verified = isVerifiedPersonSession(session, {
        listClientSessions: () =>
          Effect.succeed([{ current: true, subject, client: { deviceType: "desktop" } }] as never),
      });
      const context = yield* Effect.context<Effect.Services<typeof verified>>();
      const handlers = memoryChipRpcHandlers(verified.pipe(Effect.provideContext(context)));
      const budget = yield* handlers[MEMORY_BUDGET_WS_METHOD]({ kind: "limits" });
      const models = yield* handlers[MEMORY_MODELS_WS_METHOD]({ kind: "read" });
      const roundup = yield* handlers[MEMORY_ROUNDUP_WS_METHOD]({
        kind: "read",
        threadId,
        opening: false,
      });
      expect(encodeBudget(budget).person).toBe(expected);
      expect(encodeModels(models).person).toBe(expected);
      expect(encodeRoundup(roundup).person).toBe(expected);
    }
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("an agent gets the roundup count without the proposed notes", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    const access = yield* memoryAccess(threadId, environmentId);
    yield* access.open((store) =>
      store.propose({
        key: "roundup-private",
        text: "Private proposal text.",
        why: "Private reason.",
        kind: "project",
        scope: "workspace",
        source: "chat",
      }),
    );
    const person = memoryChipRpcHandlers(Effect.succeed(true))[MEMORY_ROUNDUP_WS_METHOD];
    const agent = memoryChipRpcHandlers(Effect.succeed(false))[MEMORY_ROUNDUP_WS_METHOD];
    yield* person({ kind: "set", mode: "onOpen" });
    const read = { kind: "read", threadId, opening: true } as const;
    expect(yield* person(read)).toMatchObject({
      mode: "onOpen",
      due: true,
      count: 1,
      items: [{ key: "roundup-private", text: "Private proposal text.", why: "Private reason." }],
    });
    expect(yield* agent(read)).toEqual({
      person: false,
      mode: "onOpen",
      due: false,
      count: 1,
      items: [],
    });
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "offers Change only the layers the sending chat ticked, and the server checks a change against them",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      // The chat that sent the proposal ticked This chat, Project and Workspace, not Personal.
      const origin = ThreadId.make("sender-chat");
      yield* saveThreadMemory(origin, ["chat", "project", "workspace"]);
      const access = yield* memoryAccess(threadId, environmentId);
      yield* access.open((s) => {
        s.propose({
          key: "queued",
          text: "Keep the queue short.",
          kind: "feedback",
          scope: "workspace",
          source: "chat",
        });
        s.queueItem({
          key: "queued",
          chain: [{ role: "chat", threadId: origin, title: "Sender" }],
          seen: 1,
          reason: "r",
          kind: "candidate",
          projectId: shell.projectId,
        });
      });
      const find = () =>
        rpcHandlers["memory.list"]({ threadId, pendingOnly: true }).pipe(
          Effect.map((rows) => rows.find((row) => row.key === "queued")!),
        );
      const note = yield* find();
      // Not Personal (unticked) and not where it already saves.
      expect(note.funnel?.changeTo).toEqual(["project"]);
      // A layer the chat did not tick is refused, and nothing moves.
      const refused = yield* Effect.flip(
        rpcHandlers["memory.retarget"]({
          threadId,
          key: "queued",
          version: note.version,
          scope: "personal",
        }),
      );
      expect(refused).toMatchObject({ detail: expect.stringContaining("not one the chat") });
      expect((yield* find()).scope).toBe("workspace");
      // An allowed one moves it, and the old version is refused afterwards.
      yield* rpcHandlers["memory.retarget"]({
        threadId,
        key: "queued",
        version: note.version,
        scope: "project",
      });
      const moved = yield* find();
      expect(moved.scope).toBe("project");
      expect(
        yield* Effect.flip(
          rpcHandlers["memory.retarget"]({
            threadId,
            key: "queued",
            version: note.version,
            scope: "workspace",
          }),
        ),
      ).toBeDefined();
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("does not offer or accept Personal for a proposal that points at a project file", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    // The sending chat ticked every box, Personal too.
    const origin = ThreadId.make("sender-chat");
    yield* saveThreadMemory(origin, ["chat", "project", "workspace", "personal"]);
    const access = yield* memoryAccess(threadId, environmentId);
    yield* access.open((s) => {
      for (const [key, extra] of [
        ["bound", { pathGlobs: ["src/**/*.ts"] }],
        ["unbound-rule", {}],
      ] as const) {
        s.propose({
          key,
          text: `Rule ${key} stays short.`,
          kind: "feedback",
          scope: "workspace",
          source: "chat",
          ...extra,
        });
        s.queueItem({
          key,
          chain: [{ role: "chat", threadId: origin, title: "Sender" }],
          seen: 1,
          reason: "r",
          kind: "candidate",
          projectId: shell.projectId,
        });
      }
    });
    const find = (key: string) =>
      rpcHandlers["memory.list"]({ threadId, pendingOnly: true }).pipe(
        Effect.map((rows) => rows.find((row) => row.key === key)!),
      );
    const bound = yield* find("bound");
    const unbound = yield* find("unbound-rule");
    expect(bound.funnel?.changeTo).toEqual(["project"]);
    expect(unbound.funnel?.changeTo).toEqual(["project", "personal"]);
    // Asking for it anyway is refused, and the proposal stays where it was.
    const refused = yield* Effect.flip(
      rpcHandlers["memory.retarget"]({
        threadId,
        key: "bound",
        version: bound.version,
        scope: "personal",
      }),
    );
    expect(refused).toBeDefined();
    expect((yield* find("bound")).scope).toBe("workspace");
    // The plain one may move.
    yield* rpcHandlers["memory.retarget"]({
      threadId,
      key: "unbound-rule",
      version: unbound.version,
      scope: "personal",
    });
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "lists what a project orchestrator holds, its own project only, and only to a person",
  () =>
    Effect.gen(function* () {
      yield* world("projectOrchestrator");
      const access = yield* memoryAccess(threadId, environmentId);
      const origin = { role: "chat" as const, threadId: "sender-chat", title: "Sender" };
      yield* access.open((s) => {
        // One held by this project's orchestrator, one by another project's, one by the main orchestrator.
        for (const [key, holder] of [
          ["mine", `project:${shell.projectId}`],
          ["other-project", "project:another"],
          ["main-held", "main"],
        ] as const)
          s.raiseCandidate({
            holder,
            proposal: {
              key,
              text: `Rule ${key} is distinct.`,
              kind: "feedback",
              scope: "workspace",
              source: "chat",
            },
            chain: [origin],
            projectId: undefined,
          });
      });
      const held = yield* rpcHandlers["memory.held"]({ threadId });
      expect(held.map((c) => c.key)).toEqual(["mine"]);
      expect(held[0]).toMatchObject({ seen: 1, chain: [{ title: "Sender" }] });
      expect(held[0]?.place).toContain(shell.projectId);
      // Read-only: there is no write handler for it, and a bot session is refused.
      const as = (subject: string) =>
        sessionHandlers(
          { sessionId: "session-1" } as never,
          {
            listClientSessions: () =>
              Effect.succeed([{ current: true, subject, client: { deviceType: "desktop" } }]),
          } as never,
          Effect.succeed(subject === "desktop-bootstrap"),
        );
      expect(
        yield* Effect.flip(as("cli-issued-session")["memory.held"]({ threadId })),
      ).toMatchObject({
        detail: expect.stringContaining("Only a person"),
      });
      expect(
        (yield* as("desktop-bootstrap")["memory.held"]({ threadId })).map((c) => c.key),
      ).toEqual(["mine"]);
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("reads this chat's own summary for the Memory page, and nothing for another chat", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    const chats = chatMemory(yield* chatMemoryDir);
    expect(yield* rpcHandlers["memory.chatSummary"]({ threadId })).toBeNull();
    chats.write(threadId, "Goal: ship the release.", "codex", 1, 4);
    chats.write("another-chat", "Goal: somebody else's.", "codex", 1, 1);
    const summary = yield* rpcHandlers["memory.chatSummary"]({ threadId });
    expect(summary?.text).toBe("Goal: ship the release.");
    expect(summary?.place).toContain(":");
    // The summary is still on disk, but a chat without memory on shows nothing.
    yield* saveThreadMemory(threadId, ["workspace", "personal"]);
    expect(yield* rpcHandlers["memory.chatSummary"]({ threadId })).toBeNull();
    yield* saveThreadMemory(threadId, ["chat", "workspace", "personal"]);
    expect((yield* rpcHandlers["memory.chatSummary"]({ threadId }))?.text).toBe(
      "Goal: ship the release.",
    );
    guestShare = true;
    expect(yield* rpcHandlers["memory.chatSummary"]({ threadId })).toBeNull();
    guestShare = false;
    const as = (subject: string) =>
      sessionHandlers(
        { sessionId: "session-1" } as never,
        {
          listClientSessions: () =>
            Effect.succeed([{ current: true, subject, client: { deviceType: "desktop" } }]),
        } as never,
        Effect.succeed(subject === "desktop-bootstrap"),
      );
    expect(
      yield* Effect.flip(as("cli-issued-session")["memory.chatSummary"]({ threadId })),
    ).toMatchObject({ detail: expect.stringContaining("Only a person") });
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "keeps a project orchestrator read-only: create, delete, undo, Change and Restore need the main orchestrator",
  () =>
    Effect.gen(function* () {
      yield* world("projectOrchestrator");
      const refused = <A, E extends { readonly detail?: string | undefined }, R>(
        effect: Effect.Effect<A, E, R>,
      ) =>
        Effect.flip(effect).pipe(
          Effect.tap((error) =>
            Effect.sync(() => expect(error.detail).toContain("main orchestrator")),
          ),
        );
      yield* refused(
        rpcHandlers["memory.addNote"]({
          threadId,
          scope: "project",
          text: "A note.",
          kind: "preference",
        }),
      );
      yield* refused(rpcHandlers["memory.deleteNote"]({ threadId, key: "deploy", version: "v" }));
      yield* refused(rpcHandlers["memory.undoDelete"]({ threadId, undoId: "u" }));
      yield* refused(
        rpcHandlers["memory.retarget"]({ threadId, key: "deploy", version: "v", scope: "project" }),
      );
      yield* refused(rpcHandlers["memory.restoreDropped"]({ threadId, key: "idea" }));
      // It still reads its own notes and its dropped list, and Change is not offered on what it lists.
      const listed = yield* rpcHandlers["memory.list"]({ threadId, pendingOnly: false });
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.every((note) => !note.funnel?.changeTo)).toBe(true);
      expect(yield* rpcHandlers["memory.dropped"]({ threadId })).toEqual([]);
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect(
  "writes a Memory page note, and deletes it with an Undo that works only inside five seconds",
  () =>
    Effect.gen(function* () {
      yield* world("globalOrchestrator");
      const { key } = yield* rpcHandlers["memory.addNote"]({
        threadId,
        scope: "personal",
        text: "Answer in plain language.",
        kind: "preference",
      });
      const own = () =>
        memoryAccess(threadId, environmentId).pipe(
          Effect.flatMap((access) => access.openPersonal((s) => s.list(false), undefined, false)),
        );
      const [added] = (yield* own()).filter((n) => n.key === key);
      // A preference is a standing instruction, stored in Personal, confirmed and "added by you".
      expect(added).toMatchObject({
        kind: "user",
        scope: "personal",
        trust: "confirmed",
        source: "added by you",
      });
      const gone = yield* rpcHandlers["memory.deleteNote"]({
        threadId,
        key,
        version: added!.version,
      });
      expect(gone.expiresAt).toBeGreaterThan(0);
      expect((yield* own()).some((n) => n.key === key)).toBe(false);
      yield* rpcHandlers["memory.undoDelete"]({ threadId, undoId: gone.undoId });
      expect((yield* own()).some((n) => n.key === key)).toBe(true);
      expect(
        yield* Effect.flip(rpcHandlers["memory.undoDelete"]({ threadId, undoId: gone.undoId })),
      ).toBeDefined();
    }).pipe(Effect.provide(layers), withCompanyPolicy),
);

it.effect("never offers or allows the move to Personal outside a company workspace", () =>
  Effect.gen(function* () {
    yield* world("globalOrchestrator");
    yield* saveThreadMemory(threadId, ["chat", "project", "workspace", "personal"]);
    const access = yield* memoryAccess(threadId, environmentId);
    yield* access.open((s) =>
      s.addNote({ key: "mine", kind: "feedback", scope: "workspace", text: "Answer briefly." }),
    );
    const summary = yield* rpcHandlers["memory.summary"]({ threadId });
    expect(summary).toMatchObject({ main: true });
    expect(summary).not.toHaveProperty("promote");
    const [note] = yield* access.open((s) => s.promote.candidates());
    const refused = yield* Effect.flip(
      rpcHandlers["memory.retarget"]({ threadId, kind: "toPersonal", notes: [note!] }),
    );
    expect(refused).toMatchObject({ detail: expect.stringContaining("not available here") });
    expect(yield* access.open((s) => s.has("mine"))).toBe(true);
  }).pipe(Effect.provide(layers), withCompanyPolicy),
);

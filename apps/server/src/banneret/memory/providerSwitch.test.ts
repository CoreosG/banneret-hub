import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { put } from "../Workspaces.ts";
import { memoryAccess } from "./access.ts";
import { bothHooks, installHook, memorySteer, replayContextEntries } from "./promptHook.ts";
import { setupSwitchNote, switchNotice, switchSide } from "./providerSwitch.ts";
import { setupIndexHook } from "./indexDelivery.ts";
import { memorySettingsHandlers } from "./settings.ts";
import { saveThreadMemory } from "../plugins/threadSettings.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";

const environmentId = EnvironmentId.make("switch-test");
const threadId = ThreadId.make("switch-chat");
const shell = liveThreadShell(threadId);
const driver = ProviderDriverKind.make;
const drivers: Record<string, string> = {
  claudeAgent: "claudeAgent",
  claude_work: "claudeAgent",
  codex: "codex",
  kiro: "kiro",
};

/** A thread whose last run was handed over from the run before it. */
function switched(input: {
  runs: ReadonlyArray<string>;
  from?: ReadonlyArray<string>;
  title?: string;
  resumed?: boolean;
}) {
  const ids = input.runs.map((_, index) => RunId.make(`run-${index + 1}`));
  const to = input.runs.at(-1)!;
  const from = input.from ?? [input.runs.at(-2)!];
  return {
    runs: input.runs.map((providerInstanceId, index) => ({
      id: ids[index],
      ordinal: index + 1,
      providerInstanceId,
    })),
    providerThreads: Object.entries(drivers).map(([providerInstanceId, kind]) => ({
      providerInstanceId,
      driver: kind,
    })),
    turnItems: [
      {
        type: "handoff",
        runId: ids.at(-1),
        ordinal: input.runs.length * 100 - 1,
        title: input.title ?? "Provider handoff",
        status: "completed",
        strategy: input.resumed ? "delta_since_target_last_seen" : "full_thread_summary",
        fromProviderInstanceIds: from,
        toProviderInstanceId: to,
        updatedAt: DateTime.makeUnsafe("2100-01-01T00:00:00Z"),
      },
    ],
    contextHandoffs: [
      {
        id: "handoff-1",
        history: { messages: Array.from({ length: 14 }), omittedItems: 47 },
        delivery: { itemIds: Array.from({ length: 12 }) },
      },
    ],
  };
}

const noChatMemory = { hasSummary: () => false, deliver: () => Effect.succeed([]) };
let records = switched({ runs: ["claudeAgent", "codex"] });
const layers = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(ThreadManagementService)({
    getThreadShell: () => Effect.succeed(shell),
    getThreadRecords: () =>
      Effect.succeed({
        ...idleThreadProjection(shell),
        ...(records as unknown as Partial<OrchestrationV2ThreadProjection>),
        thread: {
          ...idleThreadProjection(shell).thread,
          providerInstanceId: ProviderInstanceId.make(records.runs.at(-1)!.providerInstanceId),
        },
      }),
  }),
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
  // No repository: the Memory row reads the identity strictly.
  Layer.mock(ProjectEnrichmentService)({ readRepositoryIdentity: () => Effect.succeed(null) }),
  Layer.mock(BanneretRelayFeed)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "me13-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

const noteFor = (next: typeof records) =>
  Effect.gen(function* () {
    records = next;
    const hook = yield* setupSwitchNote(noChatMemory);
    return yield* hook(threadId, next.turnItems[0]!.runId!, MessageId.make("message"));
  });

const joinWorkspace = (orchestrator: boolean) =>
  Effect.gen(function* () {
    yield* put({
      workspaces: [
        {
          id: "solo",
          name: "Solo",
          kind: "solo",
          updatedAt: "2100-01-01T00:00:00Z",
          projectKeys: [`path:switch-test:/project`],
        },
      ],
    });
    yield* saveDesignations("solo", { main: orchestrator ? threadId : null, projects: {} });
  });

it("takes the file names from each profile and guesses none for an unknown provider", () => {
  expect(switchSide(driver("codex"))).toEqual({
    name: "Codex",
    integrated: true,
    project: "AGENTS.override.md or AGENTS.md",
    personal: "~/.codex/AGENTS.override.md or ~/.codex/AGENTS.md",
  });
  expect(switchSide(driver("claudeAgent"))).toEqual({
    name: "Claude Code",
    integrated: true,
    project:
      "CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md. AGENTS.md and .claude/AGENTS.md only when none of these is found",
    personal: "~/.claude/CLAUDE.md",
  });
  expect(switchSide(driver("opencode"))).toEqual({
    name: "OpenCode",
    integrated: true,
    project: "AGENTS.md, then CLAUDE.md",
    personal: "~/.config/opencode/AGENTS.md, else ~/.claude/CLAUDE.md",
  });
  // Cursor reads no personal file, so none is named.
  expect(switchSide(driver("cursor"))).toEqual({
    name: "Cursor",
    integrated: true,
    project: "CLAUDE.md, CLAUDE.local.md and AGENTS.md",
    personal: null,
  });
  expect(switchSide(driver("kiro"))).toEqual({
    name: "Kiro",
    integrated: false,
    project: null,
    personal: null,
  });
});

it.effect.each([
  {
    name: "Claude to Codex",
    next: switched({ runs: ["claudeAgent", "codex"] }),
    text: "Banneret Hub: you continue a thread that ran on Claude Code. Earlier messages are history. Your own instruction files apply.",
  },
  {
    name: "back from Codex to Claude",
    next: switched({ runs: ["claudeAgent", "codex", "claudeAgent"], resumed: true }),
    text: "Banneret Hub: since you last ran, this thread ran on Codex. Those messages are history. Your own instruction files apply.",
  },
  {
    name: "a provider with no profile",
    next: switched({ runs: ["kiro", "codex"] }),
    text: "Banneret Hub: you continue a thread that ran on Kiro. Earlier messages are history. Your own instruction files apply.",
  },
  {
    // The retry's handoff lists the failed Codex run first, but the thread came from Claude.
    name: "a retry after the first run on the new provider failed",
    next: switched({
      runs: ["codex", "claudeAgent", "codex", "codex"],
      from: ["claudeAgent", "codex"],
    }),
    text: "Banneret Hub: you continue a thread that ran on Claude Code. Earlier messages are history. Your own instruction files apply.",
  },
])("tells the new agent about $name", ({ next, text }) =>
  Effect.gen(function* () {
    expect(yield* noteFor(next)).toEqual([
      {
        key: `banneret_switch_${next.turnItems[0]!.ordinal}`,
        text,
        updatedAt: "2100-01-01T00:00:00.000Z",
      },
    ]);
  }).pipe(Effect.provide(layers)),
);

it.effect.each([
  { name: "a second account", next: switched({ runs: ["claudeAgent", "claude_work"] }) },
  {
    name: "recovered context",
    next: switched({ runs: ["codex", "codex"], title: "Recovered context" }),
  },
  {
    name: "a fork",
    next: switched({ runs: ["codex"], from: ["claudeAgent"], title: "Fork context" }),
  },
  {
    name: "a run with no handoff",
    next: { ...switched({ runs: ["codex", "codex"] }), turnItems: [] },
  },
])("says nothing for $name", ({ next }) =>
  Effect.gen(function* () {
    records = next;
    const hook = yield* setupSwitchNote(noChatMemory);
    expect(yield* hook(threadId, RunId.make("run-2"), MessageId.make("message"))).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("offers a builder's confirmed notes when switching between Codex and Claude", () =>
  Effect.gen(function* () {
    records = switched({ runs: ["claudeAgent", "codex"] });
    const ask = switchNotice({
      threadId,
      from: driver("claudeAgent"),
      to: driver("codex"),
      handoffId: ContextHandoffId.make("handoff-1"),
    });

    yield* joinWorkspace(false);
    expect((yield* ask).notes).toBeNull();
    expect((yield* noteFor(records))[0]!.text).not.toContain("banneret://join");

    yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
    yield* (yield* memoryAccess(threadId, environmentId)).open((store) => {
      store.propose({
        key: "style",
        text: "Prefer small patches.",
        source: "requested in chat",
        scope: "project",
        kind: "feedback",
      });
      store.review("style", store.list(true)[0]!.version, { kind: "confirm" });
    });
    // An ordinary chat remembers only itself by default, so it gets no index.
    expect((yield* ask).notes).toBeNull();
    expect((yield* noteFor(records))[0]!.text).not.toContain("memory index");
    yield* saveThreadMemory(threadId, ["chat", "project"]);
    expect(yield* ask).toMatchObject({
      from: { name: "Claude Code" },
      to: { name: "Codex" },
      notes: 1,
      carried: { items: 12, of: 61 },
    });
    expect((yield* noteFor(records))[0]!.text).toBe(
      "Banneret Hub: you continue a thread that ran on Claude Code. Earlier messages are history. Your own instruction files apply. Use the accompanying private Banneret memory index for the person's confirmed rules and notes.",
    );
    const hook = yield* setupIndexHook(noChatMemory);
    for (const [driver, run] of [
      ["codex", "run-2"],
      ["claudeAgent", "run-3"],
    ] as const) {
      records =
        driver === "codex"
          ? switched({ runs: ["claudeAgent", "codex"] })
          : switched({ runs: ["claudeAgent", "codex", "claudeAgent"] });
      expect(yield* hook(threadId, RunId.make(run), MessageId.make("message"))).toMatchObject([
        {
          key: `banneret_memory_index_${records.turnItems[0]!.ordinal}_0`,
          text: expect.stringContaining("Prefer small patches."),
        },
      ]);
    }
    // A cached handoff can still advertise the old index when memory is disabled mid-session.
    const [notice] = yield* noteFor(switched({ runs: ["claudeAgent", "codex"] }));
    const [index] = yield* hook(threadId, RunId.make("run-2"), MessageId.make("before"));
    const cached = {
      [notice!.key]: { kind: "untrusted", value: notice!.text },
      [index!.key]: { kind: "untrusted", value: index!.text },
      workspace: { kind: "developer", value: "workspace context" },
    };
    expect(notice!.text).toContain("memory index");
    yield* installHook(bothHooks(yield* setupSwitchNote(noChatMemory), hook), hook);
    yield* memorySettingsHandlers["memory.setSetting"]({ enabled: false });
    records = switched({ runs: ["claudeAgent", "codex", "claudeAgent", "codex"], resumed: true });
    expect((yield* ask).notes).toBeNull();
    expect((yield* noteFor(records))[0]!.text).not.toContain("memory index");
    const turn = {
      threadId,
      runId: RunId.make("run-4"),
      message: { messageId: MessageId.make("resume") },
    };
    expect(yield* replayContextEntries(cached, turn)).toEqual([["workspace", cached.workspace]]);
    expect(yield* replayContextEntries(cached)).toEqual([["workspace", cached.workspace]]);
    const picked = yield* switchNotice({ threadId, from: driver("codex"), to: driver("kiro") });
    expect(picked.carried).toBeNull();
  }).pipe(Effect.provide(layers)),
);

it.effect("keeps the reminders beside the switch note in the one prompt hook", () =>
  Effect.gen(function* () {
    const note = (key: string) => () => Effect.succeed([{ key, text: key, updatedAt: "now" }]);
    const both = bothHooks(note("switch"), note("memory_rule"));
    expect(
      (yield* both(threadId, RunId.make("run"), MessageId.make("message"))).map((n) => n.key),
    ).toEqual(["switch", "memory_rule"]);
  }),
);

it.effect("rebuilds memory on compaction and keeps only unrelated cached context", () =>
  Effect.gen(function* () {
    let latest: string | undefined = "fresh rule";
    const index = () =>
      Effect.sync(() =>
        latest ? [{ key: "banneret_memory_index_2_0", text: latest, updatedAt: "now" }] : [],
      );
    yield* installHook(index, index);
    const cached = {
      banneret_memory_index_1_0: { kind: "untrusted", value: "revoked rule" },
      banneret_memory_rule_old: { kind: "untrusted", value: "old reminder" },
      workspace: { kind: "developer", value: "workspace context" },
    };
    const turn = {
      threadId,
      runId: RunId.make("compacted"),
      message: { messageId: MessageId.make("message") },
    };
    expect(yield* replayContextEntries(cached, turn)).toEqual([
      ["workspace", cached.workspace],
      ["banneret_memory_index_2_0", { kind: "untrusted", value: "fresh rule" }],
    ]);
    latest = undefined;
    expect(yield* replayContextEntries(cached, turn)).toEqual([["workspace", cached.workspace]]);
  }),
);

it.effect("records a path rule only when the provider accepts its fresh delivery", () =>
  Effect.gen(function* () {
    let accepted = 0;
    let text: string | null = "old text";
    const message = {
      id: MessageId.make("memory-path:test"),
      createdBy: "agent",
      creationSource: "server",
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: "Memory for this path",
      },
    } as const;
    yield* memorySteer.register(
      message.id,
      Effect.sync(() => text),
      Effect.sync(() => {
        accepted++;
      }),
    );
    text = "fresh text";
    expect(yield* memorySteer.resolve(message)).toBe("fresh text");
    expect(accepted).toBe(0);
    yield* memorySteer.accept(message);
    expect(accepted).toBe(1);
    expect(yield* memorySteer.resolve(message)).toBeNull();
  }),
);

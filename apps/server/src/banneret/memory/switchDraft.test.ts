import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  TextGenerationError,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadProjection,
  type SwitchDraftInput,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { layerTest as settingsLayer } from "../../serverSettings.ts";
import { WorkspaceAccounts } from "../accounts/Gate.ts";
import { remedies } from "../accounts/selection.ts";
import * as LeaseService from "../lease/LeaseService.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { saveThreadMemory } from "../plugins/threadSettings.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";
import { chatMemory } from "./chatMemory.ts";
import { chatMemoryDir } from "./chatSummary.ts";
import { switchNotice } from "./providerSwitch.ts";
import { switchDraft } from "./switchDraft.ts";

const environmentId = EnvironmentId.make("draft-test");
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const driver = ProviderDriverKind.make;
// Built here so that no scanner takes the source for a real token.
const token = `ghp_${"a1B2".repeat(9)}`;

interface World {
  thread: Record<string, unknown>;
  runs: Array<Record<string, unknown>>;
  messages: Array<Record<string, unknown>>;
}
let world: World;
/** What each account offers, and what the writing model does. */
let models: Record<string, ReadonlyArray<string>>;
let usedUp: ReadonlyArray<string>;
let write: (prompt: string) => Effect.Effect<{ draft: string }, TextGenerationError>;
let calls: Array<{ instanceId: string; model: string; prompt: string }>;

const run = (ordinal: number, over: Record<string, unknown> = {}) => ({
  id: `run-${ordinal}`,
  ordinal,
  providerInstanceId: codex,
  status: "completed",
  startedAt: "2100-01-01T00:00:00Z",
  userMessageId: `message-${ordinal}-user`,
  contextHandoffId: null,
  ...over,
});
const turn = (ordinal: number, text = `turn ${ordinal}`) =>
  (["user", "assistant"] as const).map((role) => ({
    id: `message-${ordinal}-${role}`,
    runId: `run-${ordinal}`,
    role,
    text: `${role}: ${text}`,
    streaming: false,
    // What the person typed in the app, and the agent's reply to it.
    ...(role === "user"
      ? { createdBy: "user", creationSource: "web", personVerified: true }
      : { createdBy: "agent", creationSource: "provider" }),
  }));

/** Rewrites what the person typed in one turn. */
const say = (ordinal: number, text: string) => {
  world.messages = world.messages.map((message) =>
    message.id === `message-${ordinal}-user` ? { ...message, text } : message,
  );
};

/** A chat of `turns` finished turns; the ones in `onRecord` ran with chat memory on. */
const chat = (threadId: ThreadId, turns: number, onRecord?: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const ordinals = Array.from({ length: turns }, (_, index) => index + 1);
    const { thread } = idleThreadProjection(liveThreadShell(threadId));
    world = {
      thread: thread as unknown as Record<string, unknown>,
      runs: ordinals.map((ordinal) => run(ordinal)),
      messages: ordinals.flatMap((ordinal) => turn(ordinal)),
    };
    models = { codex: ["gpt-5"], claudeAgent: ["sonnet", "haiku"] };
    usedUp = [];
    calls = [];
    write = () => Effect.succeed({ draft: "Goal: ship it." });
    const memory = chatMemory(yield* chatMemoryDir);
    for (const ordinal of onRecord ?? ordinals) {
      memory.recordStart(threadId, `run-${ordinal}`, true);
      memory.markEligible(threadId, `run-${ordinal}`);
    }
    // Memory is off in this test server, which a draft does not depend on.
    yield* put({
      workspaces: [
        {
          id: "solo",
          name: "Solo",
          kind: "solo",
          updatedAt: "2100-01-01T00:00:00Z",
          projectKeys: [`path:draft-test:/project`],
        },
      ],
    });
    yield* saveDesignations("solo", { main: threadId, projects: {} });
  });

const provider = (instanceId: string) => ({
  instanceId,
  driver: instanceId,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: (models[instanceId] ?? []).map((slug) => ({ slug })),
  ...(usedUp.includes(instanceId)
    ? { usageLimits: { windows: [{ usedPercent: 100, resetsAt: "2200-01-01T00:00:00Z" }] } }
    : {}),
});

/** A service with only what a draft may call: anything else, such as sending a turn, fails the test. */
const inMemory = <I, S>(service: Context.Key<I, S>, members: object) =>
  Layer.succeed(service, members as S);

const layers = Layer.mergeAll(
  inMemory(ServerEnvironment, { getEnvironmentId: Effect.succeed(environmentId) }),
  inMemory(ThreadManagementService, {
    getThreadShell: (id: ThreadId) => Effect.succeed(liveThreadShell(id)),
    getThreadRecords: () =>
      Effect.sync(
        () =>
          ({
            ...idleThreadProjection(liveThreadShell(ThreadId.make("any"))),
            thread: world.thread,
            runs: world.runs,
            messages: world.messages,
          }) as unknown as OrchestrationV2ThreadProjection,
      ),
  }),
  inMemory(ProjectService, {
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  inMemory(ProviderInstanceRegistry, {
    getInstance: (instanceId: string) =>
      Effect.sync(() =>
        models[instanceId]
          ? ({
              instanceId,
              snapshot: { getSnapshot: Effect.sync(() => provider(instanceId)) },
              textGeneration: {
                runStructured: (request: {
                  prompt: string;
                  modelSelection: { instanceId: string; model: string };
                }) => {
                  calls.push({ ...request.modelSelection, prompt: request.prompt });
                  return write(request.prompt);
                },
              },
            } as never)
          : undefined,
      ),
  }),
  inMemory(ProviderInstallationGate, {
    execute: (_: string, effect: Effect.Effect<unknown>) => effect,
  }),
  settingsLayer(),
  Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
  inMemory(ProjectEnrichmentService, { readRepositoryIdentity: () => Effect.succeed(null) }),
  inMemory(BanneretRelayFeed, {}),
  ServerConfig.layerTest(process.cwd(), { prefix: "switch-draft-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

const ask = (threadId: ThreadId, over: Partial<SwitchDraftInput> = {}) =>
  switchDraft({
    threadId,
    fromInstanceId: codex,
    toInstanceId: claude,
    toModel: "sonnet",
    action: "preview",
    ...over,
  });
const generate = (threadId: ThreadId, revision: string, over: Partial<SwitchDraftInput> = {}) =>
  ask(threadId, {
    action: "generate",
    revision,
    consent: true,
    instanceId: claude,
    model: "haiku",
    ...over,
  });
const notice = (threadId: ThreadId, handoffId?: string) =>
  switchNotice({
    threadId,
    from: driver("codex"),
    to: driver("claudeAgent"),
    ...(handoffId ? { handoffId: ContextHandoffId.make(handoffId) } : {}),
  });

it.effect("offers a draft only for a picked switch on an orchestrator chat", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("offer");
    yield* chat(threadId, 1);
    expect(yield* notice(threadId)).toMatchObject({ continuity: true, notes: null });
    world.thread.archivedAt = "2100-01-01T00:00:00Z";
    expect(yield* notice(threadId)).not.toHaveProperty("continuity");
    world.thread.archivedAt = null;
    yield* saveDesignations("solo", { main: null, projects: {} });
    expect(yield* notice(threadId)).not.toHaveProperty("continuity");
    expect(yield* ask(threadId)).toMatchObject({
      status: "blocked",
      revision: "",
      count: 0,
      scope: "Only a main or project orchestrator chat has a switch draft.",
    });
    yield* saveDesignations("solo", {
      main: null,
      projects: { [world.thread.projectId as string]: threadId },
    });
    expect(yield* notice(threadId)).toMatchObject({ continuity: true });
  }).pipe(Effect.provide(layers)),
);

it.effect("previews, validates and writes one draft with the model the person picked", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("success");
    yield* chat(threadId, 2);
    const preview = yield* ask(threadId);
    expect(preview).toMatchObject({ status: "ready", count: 4 });
    expect(preview).not.toHaveProperty("text");
    expect(yield* ask(threadId, { action: "validate", revision: preview.revision })).toMatchObject({
      status: "ready",
    });
    expect(calls).toEqual([]);
    expect(yield* generate(threadId, preview.revision)).toMatchObject({
      status: "generated",
      revision: preview.revision,
      text: "Goal: ship it.",
    });
    expect(calls).toMatchObject([{ instanceId: "claudeAgent", model: "haiku" }]);
    expect(calls[0]!.prompt).toContain("assistant: turn 2");
    // Another destination model is another revision.
    expect(
      yield* ask(threadId, {
        action: "validate",
        revision: preview.revision,
        toModel: "haiku",
      }),
    ).toMatchObject({ status: "stale" });
  }).pipe(Effect.provide(layers)),
);

it.effect("reads turns from before memory was on only when the person includes them", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("never-on");
    yield* chat(threadId, 3, []);
    world.messages[2] = { ...world.messages[2], text: "We decided to keep SQLite." };
    // The account the chat runs on has no usage left; the target writes the draft itself.
    usedUp = [codex];
    write = (prompt) =>
      Effect.succeed({ draft: /We decided to keep SQLite\./.exec(prompt)?.[0] ?? "nothing" });
    expect(yield* notice(threadId)).toMatchObject({ continuity: true });
    const recorded = yield* ask(threadId);
    expect(recorded).toMatchObject({ status: "ready", count: 0 });
    expect(recorded.scope).toContain("6 messages from turns when memory was off or not recording");
    expect(yield* generate(threadId, recorded.revision)).toMatchObject({
      status: "blocked",
      scope: "No message is selected, so no model was asked.",
    });

    const earlier = yield* ask(threadId, { includeEarlier: true });
    expect(earlier).toMatchObject({ status: "ready", count: 6 });
    expect(earlier.scope).toContain("including turns with no memory record");
    // A revision belongs to the selection it showed.
    expect(
      yield* ask(threadId, {
        action: "validate",
        includeEarlier: true,
        revision: recorded.revision,
      }),
    ).toMatchObject({ status: "stale" });
    expect(yield* generate(threadId, earlier.revision)).toMatchObject({ status: "stale" });
    expect(
      yield* generate(threadId, earlier.revision, { includeEarlier: true, consent: false }),
    ).toMatchObject({ status: "blocked" });
    expect(calls).toEqual([]);

    expect(
      yield* generate(threadId, earlier.revision, { includeEarlier: true, model: "sonnet" }),
    ).toMatchObject({ status: "generated", text: "We decided to keep SQLite." });
    expect(calls).toMatchObject([{ instanceId: "claudeAgent", model: "sonnet" }]);
  }).pipe(Effect.provide(layers)),
);

it.effect("keeps unrecorded turns out while This chat is unticked or unreadable", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("unticked");
    yield* chat(threadId, 2, [2]);
    const open = yield* ask(threadId, { includeEarlier: true });
    expect(open).toMatchObject({ status: "ready", count: 4 });
    const keptOut = Effect.gen(function* () {
      const preview = yield* ask(threadId, { includeEarlier: true });
      expect(preview).toMatchObject({ status: "ready", count: 2 });
      expect(preview.scope).toContain("Earlier history stays out: This chat memory is off");
      expect(yield* generate(threadId, open.revision, { includeEarlier: true })).toMatchObject({
        status: "stale",
      });
    });
    yield* saveThreadMemory(threadId, []);
    yield* keptOut;
    yield* saveThreadMemory(threadId, null);
    expect(yield* ask(threadId, { includeEarlier: true })).toMatchObject({ count: 4 });
    const path = yield* Path.Path;
    yield* (yield* FileSystem.FileSystem).writeFileString(
      path.join(path.dirname(yield* workspacesFilePath), "banneret-settings.json"),
      "not json",
    );
    yield* keptOut;
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("reads across a time memory was off, latest 24 only and after a cleared context", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("off-again");
    // Recorded, then off for turns 6 to 20, then recorded again.
    yield* chat(threadId, 25, [1, 2, 3, 4, 5, 21, 22, 23, 24, 25]);
    expect(yield* ask(threadId)).toMatchObject({ count: 20 });
    const earlier = yield* ask(threadId, { includeEarlier: true });
    expect(earlier).toMatchObject({ status: "ready", count: 24 });
    expect(earlier.scope).toContain("26 messages over the limit of 24");
    yield* generate(threadId, earlier.revision, { includeEarlier: true });
    const sent = (prompt: string) =>
      Array.from(prompt.matchAll(/user: turn (\d+)/g), (match) => Number(match[1]));
    // The first four requests, then turns 16 to 25: both sides of the time memory came back on.
    expect(sent(calls[0]!.prompt)).toEqual([
      1,
      2,
      3,
      4,
      ...Array.from({ length: 10 }, (_, index) => index + 16),
    ]);

    world.runs[17] = run(18, { freshContext: true });
    const cleared = yield* ask(threadId, { includeEarlier: true });
    expect(cleared).toMatchObject({ status: "ready", count: 16 });
    expect(yield* generate(threadId, earlier.revision, { includeEarlier: true })).toMatchObject({
      status: "stale",
    });
    yield* generate(threadId, cleared.revision, { includeEarlier: true });
    expect(sent(calls[1]!.prompt)).toEqual(Array.from({ length: 8 }, (_, index) => index + 18));
    expect(calls).toHaveLength(2);
  }).pipe(Effect.provide(layers)),
);

it.effect("keeps the first requests and the newest work of a long chat memory never saw", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("long-earlier");
    yield* chat(threadId, 40, []);
    say(1, "BEFORE THE CLEAR");
    world.runs[1] = run(2, { freshContext: true });
    say(2, "GOAL: a tide clock for the harbour.");
    say(3, "DECIDED: brass hands.");
    say(4, "DECIDED: no battery.");
    say(5, `key ${token}`);
    say(40, "LATEST: paint the dial.");
    usedUp = [codex];
    expect(yield* notice(threadId)).toMatchObject({ continuity: true });
    const preview = yield* ask(threadId, { includeEarlier: true });
    expect(preview).toMatchObject({ status: "ready", count: 24 });
    expect(preview.scope).toBe(
      "From this chat's saved turns, including turns with no memory record: the first 4 you typed and the newest 20 others. Left out: 53 messages over the limit of 24; 1 message that may hold a secret; 2 messages from before the context was cleared. Attachments, tool output, files and notes are never read.",
    );
    expect(
      yield* generate(threadId, preview.revision, { includeEarlier: true, consent: false }),
    ).toMatchObject({ status: "blocked" });
    expect(calls).toEqual([]);
    expect(yield* generate(threadId, preview.revision, { includeEarlier: true })).toMatchObject({
      status: "generated",
    });
    expect(calls).toMatchObject([{ instanceId: "claudeAgent" }]);
    const { prompt } = calls[0]!;
    const found = Array.from(
      prompt.matchAll(/GOAL|DECIDED: \w+|LATEST|BEFORE THE CLEAR|ghp_|user: turn \d+/g),
      (match) => match[0],
    );
    expect(found).toEqual([
      "GOAL",
      "DECIDED: brass",
      "DECIDED: no",
      "user: turn 6",
      ...Array.from({ length: 9 }, (_, index) => `user: turn ${index + 31}`),
      "LATEST",
    ]);
    // Without the opt-in the same chat still reads nothing.
    expect(yield* ask(threadId)).toMatchObject({ count: 0 });
  }).pipe(Effect.provide(layers)),
);

it.effect("says when earlier history is incomplete, so a later change of mind gets checked", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("reversal");
    const check = "Check for decisions that changed later.";
    yield* chat(threadId, 30, []);
    say(1, "GOAL: keep the data in SQLite.");
    say(12, "REVERSED: we moved to PostgreSQL.");
    say(30, "DEADLINE: Friday.");
    const omitted = yield* ask(threadId, { includeEarlier: true });
    expect(omitted.warning).toBe(`Some messages were omitted. ${check}`);
    yield* generate(threadId, omitted.revision, { includeEarlier: true });
    expect(calls[0]!.prompt).toContain("SQLite");
    expect(calls[0]!.prompt).toContain("DEADLINE");
    // The reversal is not in what the model read, which is why the person is asked to check.
    expect(calls[0]!.prompt).not.toContain("PostgreSQL");

    say(30, `DEADLINE: Friday. ${"x".repeat(1500)}`);
    const both = yield* ask(threadId, { includeEarlier: true });
    expect(both.warning).toBe(`Some messages were omitted or shortened. ${check}`);
    expect(calls).toHaveLength(1);

    yield* chat(threadId, 1, []);
    say(1, "x".repeat(1501));
    expect((yield* ask(threadId, { includeEarlier: true })).warning).toBe(
      `Some messages were shortened. ${check}`,
    );
    say(1, "x".repeat(1500));
    expect((yield* ask(threadId, { includeEarlier: true })).warning).toBeUndefined();
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("asks the account policy about the move as the real switch does", () => {
  const requests: Array<{ instanceId: string; previousId?: string | undefined }> = [];
  let hold: "selection_conflict" | "account_required" | undefined = "selection_conflict";
  return Effect.gen(function* () {
    const threadId = ThreadId.make("account");
    yield* chat(threadId, 1);
    expect(yield* ask(threadId)).toMatchObject({
      status: "blocked",
      revision: "",
      scope: remedies.selection_conflict,
      remedy: "selection_conflict",
    });
    expect(requests).toMatchObject([
      {
        instanceId: claude,
        previousId: (world.thread.modelSelection as { instanceId: string }).instanceId,
      },
    ]);
    hold = "account_required";
    expect(yield* ask(threadId)).toMatchObject({ status: "blocked", remedy: "account_required" });
    hold = undefined;
    expect(yield* ask(threadId)).toMatchObject({ status: "ready" });
    expect(calls).toEqual([]);
  }).pipe(
    Effect.provideService(WorkspaceAccounts, {
      resolve: (input: (typeof requests)[number]) =>
        Effect.sync(() => {
          requests.push(input);
          return input.previousId && hold ? { hold } : { id: input.instanceId };
        }),
    } as unknown as NonNullable<typeof WorkspaceAccounts.Service>),
    Effect.provide(layers),
  );
});

it.effect("leaves out what is not the person's own, also when earlier turns are included", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("others");
    yield* chat(threadId, 8, []);
    const change = (id: string, over: Record<string, unknown>) => {
      world.messages = world.messages.map((message) =>
        message.id === id ? { ...message, ...over } : message,
      );
    };
    change("message-1-user", { context: { guest: { name: "Sam" } } });
    change("message-2-user", { createdBy: "agent", senderThreadId: "other" });
    change("message-3-user", { scheduledTaskId: "nightly" });
    change("message-4-user", { linkedSender: {} });
    world.runs[4] = run(5, { status: "rolled_back" });
    world.runs[5] = run(6, { userMessageId: "agent-ask:6" });
    // A cleared context starts at turn 8.
    world.runs[7] = run(8, { freshContext: true });
    const cleared = yield* ask(threadId, { includeEarlier: true });
    expect(cleared).toMatchObject({ status: "ready", count: 2 });
    expect(cleared.scope).toContain("12 messages from before the context was cleared");
    world.runs[7] = run(8);
    const preview = yield* ask(threadId, { includeEarlier: true });
    // Only turns 7 and 8 are left.
    expect(preview).toMatchObject({ status: "ready", count: 4 });
    expect(preview.scope).toContain("8 messages from agent, scheduled, guest or other turns");
    expect(preview.scope).toContain("2 messages from company chat turns");
    yield* generate(threadId, preview.revision, { includeEarlier: true });
    expect(calls[0]!.prompt).not.toMatch(/turn [1-6]/);
  }).pipe(Effect.provide(layers)),
);

it.effect("has no draft for a model change on the same account", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("same-account");
    yield* chat(threadId, 1);
    models = { ...models, codex: ["gpt-5", "gpt-5-mini"] };
    for (const includeEarlier of [false, true])
      expect(
        yield* ask(threadId, { toInstanceId: codex, toModel: "gpt-5-mini", includeEarlier }),
      ).toMatchObject({
        status: "blocked",
        scope: "A switch draft is only for a move to another account.",
      });
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("reads the latest recorded messages and names what it left out", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("long");
    // Turns 1 to 5 ran with memory off.
    yield* chat(
      threadId,
      40,
      Array.from({ length: 35 }, (_, index) => index + 6),
    );
    world.messages = world.messages.map((message) =>
      message.id === "message-40-user" ? { ...message, text: `key ${token}` } : message,
    );
    world.runs[38] = run(39, { userMessageId: "chat-39" });
    const preview = yield* ask(threadId);
    expect(preview).toMatchObject({ status: "ready", count: 23 });
    expect(preview.scope).toBe(
      "From this chat's recorded turns. Left out: 10 messages from turns when memory was off or not recording for this chat; 44 messages older than the latest 24; 1 message that may hold a secret; 2 messages from company chat turns. Attachments, tool output, files and notes are never read.",
    );
    yield* generate(threadId, preview.revision);
    expect(calls[0]!.prompt).not.toContain(token);
    expect(calls[0]!.prompt).not.toContain("turn 5");
    expect(calls[0]!.prompt).not.toContain("turn 39");
  }).pipe(Effect.provide(layers)),
);

it.effect("refuses a revision once the chat, its role or the account has moved on", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("stale");
    yield* chat(threadId, 2);
    const { revision } = yield* ask(threadId);
    world.runs.push(run(3));
    world.messages.push(...turn(3));
    expect(yield* ask(threadId, { action: "validate", revision })).toMatchObject({
      status: "stale",
      revision: "",
    });
    expect(yield* generate(threadId, revision)).toMatchObject({ status: "stale" });
    world.runs.push(run(4, { providerInstanceId: claude }));
    expect(yield* ask(threadId)).toMatchObject({ status: "stale" });
    world.runs.pop();
    yield* saveDesignations("solo", { main: null, projects: {} });
    expect(yield* generate(threadId, revision)).toMatchObject({ status: "blocked" });
    expect(calls).toEqual([]);

    // The role goes while the model writes: the draft is not handed over.
    yield* saveDesignations("solo", { main: threadId, projects: {} });
    const current = yield* ask(threadId);
    const release = yield* Deferred.make<void>();
    const writing = yield* Deferred.make<void>();
    write = () =>
      Deferred.succeed(writing, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as({ draft: "late" }),
      );
    const first = yield* Effect.forkChild(generate(threadId, current.revision));
    yield* Deferred.await(writing);
    expect(yield* generate(threadId, current.revision)).toMatchObject({
      status: "blocked",
      scope: "A draft is already being written for this chat.",
    });
    yield* saveDesignations("solo", { main: null, projects: {} });
    yield* Deferred.succeed(release, undefined);
    const late = yield* Fiber.join(first);
    expect(late).toMatchObject({ status: "stale" });
    expect(late).not.toHaveProperty("text");
    expect(calls).toHaveLength(1);
  }).pipe(Effect.provide(layers)),
);

it.effect("asks the picked model once, and can be asked again after a failure", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("retry");
    yield* chat(threadId, 1);
    const { revision } = yield* ask(threadId);
    write = () =>
      Effect.fail(new TextGenerationError({ operation: "generateThreadTitle", detail: "quota" }));
    expect(yield* generate(threadId, revision)).toMatchObject({ status: "failed", revision });
    expect(calls).toHaveLength(1);
    write = () => Effect.succeed({ draft: `use ${token}` });
    const secret = yield* generate(threadId, revision);
    expect(secret).toMatchObject({ status: "blocked" });
    expect(secret).not.toHaveProperty("text");
    write = () => Effect.succeed({ draft: "Goal: again." });
    expect(yield* generate(threadId, revision)).toMatchObject({
      status: "generated",
      text: "Goal: again.",
    });
  }).pipe(Effect.provide(layers)),
);

it.effect("calls no model without consent or an available model", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("refused");
    yield* chat(threadId, 1);
    const { revision } = yield* ask(threadId);
    expect(yield* generate(threadId, revision, { consent: false })).toMatchObject({
      status: "blocked",
    });
    // An old revision is stale whether or not the person agreed.
    expect(yield* generate(threadId, "old", { consent: false })).toMatchObject({
      status: "stale",
      revision: "",
    });
    expect(yield* generate(threadId, revision, { model: "gone" })).toMatchObject({
      status: "blocked",
    });
    expect(
      yield* generate(threadId, revision, { instanceId: ProviderInstanceId.make("removed") }),
    ).toMatchObject({ status: "blocked" });
    usedUp = [claude];
    expect(yield* generate(threadId, revision)).toMatchObject({
      status: "blocked",
      scope: "That account has reached a usage limit. Pick another.",
      remedy: "quota",
    });
    usedUp = [];
    models = { ...models, claudeAgent: ["haiku"] };
    // The destination model was removed.
    expect(yield* ask(threadId)).toMatchObject({ status: "blocked", revision: "" });
    world.thread.guestShare = {};
    expect(yield* ask(threadId)).toMatchObject({
      scope: "Shared and linked chats have no switch draft.",
    });
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("refuses a session that is not the person's", () =>
  Effect.gen(function* () {
    const handlers = LeaseService.sessionHandlers({} as never, {} as never, Effect.succeed(false));
    const error = yield* handlers["memory.switchDraft"]({
      threadId: ThreadId.make("agent"),
      fromInstanceId: codex,
      toInstanceId: claude,
      toModel: "sonnet",
      action: "preview",
    }).pipe(Effect.flip);
    expect(error).toMatchObject({
      detail: "Only a person can ask for a switch draft, from their own device.",
    });
  }).pipe(Effect.provide(layers)),
);

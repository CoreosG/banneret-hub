// The memory chip's server side: budget, memory models and roundup (PRD-MEM-memory-parity S14-S19, S27, S34).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  MEMORY_BUDGET_WS_METHOD,
  MEMORY_MODELS_WS_METHOD,
  MEMORY_ROUNDUP_WS_METHOD,
  ProviderInstanceId,
  type MemoryBudgetRequest,
  type MemoryBudgetResult,
  type MemoryModelsRequest,
  type MemoryModelsView,
  type MemoryRoundupRequest,
  type MemoryRoundupView,
  type MemoryModelInput,
  TaskLeaseError,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { installMachinePolicyGate } from "../machinePolicyGate.ts";
import { readCaptureSettings } from "./captureSettings.ts";
import { defaultNoteFade, noteFadeFor } from "./noteFade.ts";
import {
  budgetState,
  budgetView,
  effectiveLimits,
  MemoryBudgetCeiling,
  closedOnFailure,
  pathBytesAcross,
  splitIndexBytes,
  tokensOf,
  unmeasuredBudget,
} from "./memoryBudget.ts";
import { memoryChipRpcHandlers } from "./memoryChip.ts";
import {
  entryId,
  installMemoryModelAccess,
  judgeSameRules,
  memoryModelsView,
  nearTexts,
  placeEntries,
  setMemoryModels,
  withMemoryModel,
  type EntryInfo,
  type MemoryModelAccess,
} from "./memoryModels.ts";
import { dayOf, inWorkspace, roundupDue } from "./roundup.ts";
import { standingRulesLabel } from "./store.ts";
import { ThreadId } from "@t3tools/contracts";

const layers = ServerConfig.layerTest(process.cwd(), { prefix: "memory-chip-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const entry = (instance: string, model: string): MemoryModelInput => ({
  instanceId: ProviderInstanceId.make(instance),
  model,
});
const ok: EntryInfo = { driver: "claude", local: false, unavailable: null };
const thread = ThreadId.make("thread-1");

/** A provider side where `down` instances cannot answer and `drivers` names each instance's provider. */
interface FakeState {
  down: Set<string>;
  /** The driver the chat runs on; undefined when the server cannot resolve it. */
  own: string | undefined;
  calls: string[];
  answer: ReadonlyArray<number>;
  /** The small text model of the chat's provider, when it has one. */
  ownModel?: string;
  /** Instances that run on this machine, as the server knows them. */
  local?: Set<string>;
  /** Holds every answer until released, so a judgment can be in flight. */
  gate?: Deferred.Deferred<void>;
  /** Released when an answer is asked for. */
  started?: Deferred.Deferred<void>;
}
const fakeAccess = (state: FakeState, drivers: Record<string, string>): MemoryModelAccess => ({
  info: (e) =>
    Effect.succeed({
      driver: drivers[e.instanceId],
      local: state.local?.has(e.instanceId) ?? false,
      unavailable: state.down.has(e.instanceId) ? "Signed out." : null,
    }),
  own: () =>
    Effect.succeed(
      state.own === undefined
        ? undefined
        : { instanceId: "own", driver: state.own, model: state.ownModel },
    ),
  ask: (e) =>
    Effect.gen(function* () {
      state.calls.push(e.instanceId);
      if (state.started) yield* Deferred.succeed(state.started, undefined);
      if (state.gate) yield* Deferred.await(state.gate);
      return { same: state.answer } as never;
    }),
});

it("places the first entry that can answer as active and the rest as standby", () => {
  const entries = [entry("a", "m1"), entry("b", "m2"), entry("c", "m3")];
  const infoOf: EntryInfo[] = [
    { driver: "claude", local: false, unavailable: "Signed out." },
    ok,
    ok,
  ];
  expect(
    placeEntries({
      entries,
      sameProviderOnly: false,
      ownDriver: "claude",
      mode: "work",
      infoOf,
    }).map((p) => p.status),
  ).toEqual(["unavailable", "active", "standby"]);
});

it("Same provider only skips other providers' entries, but not a local one", () => {
  const entries = [entry("a", "m1"), entry("b", "m2"), entry("c", "m3")];
  const infoOf: EntryInfo[] = [
    { driver: "codex", local: false, unavailable: null },
    { driver: "ollama", local: true, unavailable: null },
    { driver: "claude", local: false, unavailable: null },
  ];
  const placed = placeEntries({
    entries,
    sameProviderOnly: true,
    ownDriver: "claude",
    mode: "work",
    infoOf,
  });
  expect(placed.map((p) => p.status)).toEqual(["skipped", "active", "standby"]);
  expect(placed[0]?.reason).toContain("Same provider only");
  // A view that is not for one chat does no work, so it skips nothing.
  expect(
    placeEntries({
      entries,
      sameProviderOnly: true,
      ownDriver: undefined,
      mode: "view",
      infoOf,
    }).map((p) => p.status),
  ).toEqual(["active", "standby", "standby"]);
});

it("Same provider only fails closed: an unknown chat provider leaves only local entries", () => {
  const entries = [entry("a", "m1"), entry("b", "m2"), entry("c", "m3")];
  const infoOf: EntryInfo[] = [
    { driver: "claude", local: false, unavailable: null },
    { driver: "ollama", local: true, unavailable: null },
    { driver: "codex", local: false, unavailable: null },
  ];
  const placed = placeEntries({
    entries,
    sameProviderOnly: true,
    ownDriver: undefined,
    mode: "work",
    infoOf,
  });
  expect(placed.map((p) => p.status)).toEqual(["skipped", "active", "skipped"]);
  expect(placed[0]?.reason).toContain("not known");
  const none = placeEntries({
    entries: [entry("a", "m1")],
    sameProviderOnly: true,
    ownDriver: undefined,
    mode: "work",
    infoOf: [infoOf[0]!],
  });
  expect(none.map((p) => p.status)).toEqual(["skipped"]);
});

it.effect("a client's local flag is never taken: the server decides what runs here", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(), own: "claude", calls: [], answer: [] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "codex", o: "ollama" }));
    state.local = new Set(["o"]);
    yield* setMemoryModels({
      entries: [
        { ...entry("a", "small"), local: true } as never,
        { ...entry("o", "tiny"), local: false } as never,
      ],
      sameProviderOnly: true,
    });
    const view = yield* memoryModelsView(thread);
    expect(view.entries.map((e) => [e.id, e.local, e.status])).toEqual([
      ["a:small", false, "skipped"],
      ["o:tiny", true, "active"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("with Same provider only and an unknown chat provider, no remote entry is asked", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(), own: undefined, calls: [], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude", b: "codex" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini")],
      sameProviderOnly: true,
    });
    const run = withMemoryModel(thread, (ask, e) =>
      ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
    );
    expect(yield* run).toBeUndefined();
    expect(state.calls).toEqual([]);
    expect((yield* memoryModelsView(thread)).warning?.text).toContain("memory work is skipped");
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("a provider removed while a judgment is in flight stays removed", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const started = yield* Deferred.make<void>();
    const state: FakeState = {
      down: new Set(),
      own: "claude",
      calls: [],
      answer: [0],
      gate,
      started,
    };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude", b: "claude" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini")],
      sameProviderOnly: false,
    });
    const run = withMemoryModel(thread, (ask, e) =>
      ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
    );
    const flying = yield* Effect.forkChild(run);
    yield* Deferred.await(started);
    // The person takes the first provider out while its answer is on the way.
    yield* setMemoryModels({ entries: [entry("b", "mini")], sameProviderOnly: false });
    yield* Deferred.succeed(gate, undefined);
    // The answer of a provider no longer listed is not used, and nothing writes the old list back.
    expect(yield* Fiber.join(flying)).toBeUndefined();
    const view = yield* memoryModelsView(thread);
    expect(view.entries.map((e) => e.id)).toEqual(["b:mini"]);
    expect(view.lastFallback).toBeNull();
    expect(view.warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("the person's list is kept, de-duplicated, and read back with its status", () =>
  Effect.gen(function* () {
    const state = { down: new Set<string>(), own: "claude", calls: [] as string[], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude", b: "codex" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini"), entry("a", "small")],
      sameProviderOnly: false,
    });
    const view = yield* memoryModelsView(thread);
    expect(view.entries.map((e) => e.id)).toEqual(["a:small", "b:mini"]);
    expect(view.entries.map((e) => e.status)).toEqual(["active", "standby"]);
    expect(view.active).toBe("a:small");
    expect(view.warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("Settings records a first-run fallback even before any model has succeeded", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(["a"]), own: "codex", calls: [], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "codex", b: "codex", c: "codex" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini"), entry("c", "tiny")],
      sameProviderOnly: true,
    });
    yield* withMemoryModel(thread, (ask, e) =>
      ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
    );
    expect(state.calls).toEqual(["b"]);
    const view = yield* memoryModelsView(undefined);
    expect(view.active).toBe("b:mini");
    expect(view.lastFallback).toMatchObject({
      at: expect.any(String),
      from: "a:small",
      to: "b:mini",
      reason: "Signed out.",
    });
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("Settings reflects failed requests without preventing retries or recovery", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(), own: "codex", calls: [], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "codex", b: "codex", c: "codex" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini"), entry("c", "tiny")],
      sameProviderOnly: true,
    });
    const failing = new Set(["a"]);
    const run = withMemoryModel(thread, (_, e) =>
      failing.has(e.instanceId)
        ? Effect.fail(new TaskLeaseError({ reason: "failed", detail: "no response" }))
        : Effect.succeed(e.model),
    );
    expect(yield* run).toBe("mini");
    const view = yield* memoryModelsView(undefined);
    expect(view.active).toBe("b:mini");
    expect(view.entries.map((e) => e.status)).toEqual(["unavailable", "active", "standby"]);
    expect(view.lastFallback).toMatchObject({
      from: "a:small",
      to: "b:mini",
      reason: "It did not answer.",
    });
    failing.add("b");
    failing.add("c");
    expect(yield* run).toBeUndefined();
    const none = yield* memoryModelsView(thread);
    expect(none.active).toBeNull();
    expect(none.warning).not.toBeNull();
    failing.clear();
    expect(yield* run).toBe("small");
    const recovered = yield* memoryModelsView(undefined);
    expect(recovered.active).toBe("a:small");
    expect(recovered.warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("machine Settings reports the model that answered across provider restrictions", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(), own: "claudeAgent", calls: [], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "codex", b: "claudeAgent" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini")],
      sameProviderOnly: true,
    });
    yield* withMemoryModel(thread, (ask, e) =>
      ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
    );
    const view = yield* memoryModelsView(undefined);
    expect(view.active).toBe("b:mini");
    expect(view.lastFallback).toBeNull();
    expect(view.entries.map((e) => e.status)).toEqual(["standby", "active"]);
    yield* withMemoryModel(thread, () =>
      Effect.fail(new TaskLeaseError({ reason: "failed", detail: "no response" })),
    );
    const none = yield* memoryModelsView(undefined);
    expect(none.active).toBeNull();
    expect(none.entries.map((e) => e.status)).toEqual(["standby", "unavailable"]);
    expect(none.warning).not.toBeNull();
    state.own = "codex";
    expect((yield* memoryModelsView(thread)).active).toBe("a:small");
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("work moves down the list, records when and why, and warns when nothing answers", () =>
  Effect.gen(function* () {
    const state = { down: new Set<string>(), own: "claude", calls: [] as string[], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude", b: "codex" }));
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "mini")],
      sameProviderOnly: false,
    });
    const run = withMemoryModel(thread, (ask, e) =>
      ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
    );
    expect(yield* run).toEqual({ same: [0] });
    expect(state.calls).toEqual(["a"]);
    state.down.add("a");
    yield* run;
    expect(state.calls).toEqual(["a", "b"]);
    const moved = yield* memoryModelsView(thread);
    expect(moved.active).toBe("b:mini");
    expect(moved.lastFallback).toMatchObject({
      from: "a:small",
      to: "b:mini",
      reason: "Signed out.",
    });
    state.down.add("b");
    expect(yield* run).toBeUndefined();
    // The chat's own model never stands in: nothing ran after the two entries failed to be available.
    expect(state.calls).toEqual(["a", "b"]);
    const none = yield* memoryModelsView(thread);
    expect(none.active).toBeNull();
    expect(none.warning?.text).toContain("memory work is skipped");
    state.down.clear();
    yield* run;
    expect((yield* memoryModelsView(thread)).warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("a model's verdict decides which wording is the same rule", () =>
  Effect.gen(function* () {
    const state = { down: new Set<string>(), own: "claude", calls: [] as string[], answer: [1] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude" }));
    // No list, and the chat's provider has no small text model: the caller keeps its word-overlap check.
    const before = yield* judgeSameRules(thread, "Always run lint first", [
      "Run lint before tests",
    ]);
    expect(before).toBeUndefined();
    yield* setMemoryModels({ entries: [entry("a", "small")], sameProviderOnly: true });
    const existing = ["Use tabs for indentation", "Run lint before tests", "Run lint on commit"];
    const verdicts = yield* judgeSameRules(thread, "Always run lint first", existing);
    // Only wording that shares words is sent; the model's answer is by position in what was sent.
    expect(verdicts).toBeDefined();
    expect(verdicts!.has("Use tabs for indentation")).toBe(false);
    expect([...verdicts!.values()].filter(Boolean)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("with no entry listed, the chat's own provider's small model does the work", () =>
  Effect.gen(function* () {
    const state: FakeState = {
      down: new Set(),
      own: "claude",
      ownModel: "haiku",
      calls: [],
      answer: [0],
    };
    yield* installMemoryModelAccess(fakeAccess(state, { own: "claude" }));
    const asked: string[] = [];
    const run = withMemoryModel(thread, (ask, e) => {
      asked.push(entryId(e));
      return ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) });
    });
    expect(yield* run).toEqual({ same: [0] });
    // Another chat's provider is another shipped entry, which is not a fallback.
    state.ownModel = "mini";
    yield* run;
    expect(asked).toEqual(["own:haiku", "own:mini"]);
    expect((yield* memoryModelsView(thread)).lastFallback).toBeNull();
    // The person's own list replaces it.
    yield* setMemoryModels({ entries: [entry("own", "chosen")], sameProviderOnly: true });
    yield* run;
    expect(asked.at(-1)).toBe("own:chosen");
    // When it cannot answer the work is skipped: nothing else stands in, and a warning says so.
    state.down.add("own");
    expect(yield* run).toBeUndefined();
    expect(asked).toHaveLength(3);
    expect((yield* memoryModelsView(thread)).warning?.text).toContain("memory work is skipped");
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("a held entry stops the work before anything is asked or recorded", () =>
  Effect.gen(function* () {
    const state: FakeState = { down: new Set(), own: "claude", calls: [], answer: [0] };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude" }));
    yield* setMemoryModels({ entries: [entry("a", "small")], sameProviderOnly: true });
    const result = yield* withMemoryModel(
      thread,
      (ask, e) =>
        ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
      { hold: () => Effect.succeed(true) },
    );
    expect(result).toBeUndefined();
    expect(state.calls).toEqual([]);
    expect((yield* memoryModelsView(thread)).warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it.effect("no chat text goes to a provider the company's signed policy refuses", () =>
  Effect.gen(function* () {
    const state: FakeState = {
      down: new Set(),
      own: "claude",
      ownModel: "haiku",
      calls: [],
      answer: [0],
    };
    yield* installMemoryModelAccess(fakeAccess(state, { a: "claude", b: "claude", own: "claude" }));
    const refused = new Set(["a"]);
    const refusal = (id: string) => (refused.has(id) ? "Acme refuses it." : null);
    yield* installMachinePolicyGate({
      turn: ({ modelSelection }) => Effect.succeed(refusal(modelSelection.instanceId)),
      text: () => Effect.succeed(refusal),
      layoutCommands: () => Effect.succeed(null),
    });
    const askFor = (chat: ThreadId | undefined) =>
      withMemoryModel(chat, (ask, e) =>
        ask(e, { prompt: "x", schema: Schema.Struct({ same: Schema.Array(Schema.Number) }) }),
      );
    yield* setMemoryModels({
      entries: [entry("a", "small"), entry("b", "small")],
      sameProviderOnly: false,
    });
    yield* askFor(thread);
    expect(state.calls).toEqual(["b"]);
    const view = yield* memoryModelsView(thread);
    expect(view.entries.map((e) => [e.status, e.reason])).toEqual([
      ["skipped", "Acme refuses it."],
      ["active", null],
    ]);
    expect(view.lastFallback).toBeNull();

    // A model on this machine is not exempt.
    state.local = new Set(["b"]);
    refused.add("b");
    expect(yield* askFor(thread)).toBeUndefined();
    // Work that names no chat is held to it too.
    expect(yield* askFor(undefined)).toBeUndefined();
    // With no list, so is the small model of the chat's own provider.
    refused.add("own");
    yield* setMemoryModels({ entries: [], sameProviderOnly: true });
    expect(yield* askFor(thread)).toBeUndefined();
    expect(state.calls).toEqual(["b"]);
  }).pipe(Effect.scoped, Effect.provide(layers)),
);

it("sends the model only wording near the new rule", () => {
  expect(nearTexts("run lint first", ["tabs only", "run lint on commit"])).toEqual([
    "run lint on commit",
  ]);
});

it("holds the budget limits down by a company ceiling and never above it", () => {
  const person = { warnPercent: 8, indexOnlyPercent: 30 };
  expect(effectiveLimits(person, undefined)).toEqual(person);
  expect(effectiveLimits(person, { warnPercent: 3, indexOnlyPercent: 12 })).toEqual({
    warnPercent: 3,
    indexOnlyPercent: 12,
  });
  // A person who set lower limits keeps them under a higher ceiling.
  expect(
    effectiveLimits(
      { warnPercent: 2, indexOnlyPercent: 6 },
      { warnPercent: 5, indexOnlyPercent: 10 },
    ),
  ).toEqual({ warnPercent: 2, indexOnlyPercent: 6 });
});

it("measures the cost and names the state against the window", () => {
  const limits = { warnPercent: 5, indexOnlyPercent: 10 };
  expect(tokensOf(4001)).toBe(1001);
  expect(budgetState(null, limits)).toBe("ok");
  expect(budgetState(4.9, limits)).toBe("ok");
  expect(budgetState(5, limits)).toBe("warn");
  expect(budgetState(10, limits)).toBe("indexOnly");
  const view = budgetView({
    bytes: { rules: 4000, index: 20000, summary: 4000, paths: 0 },
    window: 200_000,
    limits,
  });
  expect(view).toMatchObject({ tokens: 7000, percent: 3.5, state: "ok" });
  expect(view.parts).toEqual({ rules: 1000, index: 5000, summary: 1000, paths: 0 });
  // No window reported: the tokens show alone and nothing is judged.
  expect(
    budgetView({ bytes: { rules: 0, index: 400_000, summary: 0, paths: 0 }, window: null, limits }),
  ).toMatchObject({ tokens: 100_000, percent: null, state: "ok" });
});

it("splits the index from the standing rules at their label", () => {
  const parts = ['Private memory.\n{"key":"a"}', `\n${standingRulesLabel}\n{"key":"r"}`];
  const split = splitIndexBytes(parts);
  expect(split.rules).toBeGreaterThan(standingRulesLabel.length);
  expect(split.index + split.rules).toBe(Buffer.byteLength(parts.join("\n")));
  expect(splitIndexBytes(["no rules here"]).rules).toBe(0);
});

it("a roundup shows only when it is on, something waits, and its turn has come", () => {
  const base = { count: 2, opening: false, shownOn: null, today: "2026-12-06" } as const;
  expect(roundupDue({ ...base, mode: "off" })).toBe(false);
  expect(roundupDue({ ...base, mode: "daily", count: 0 })).toBe(false);
  expect(roundupDue({ ...base, mode: "daily" })).toBe(true);
  expect(roundupDue({ ...base, mode: "daily", shownOn: "2026-12-06" })).toBe(false);
  expect(roundupDue({ ...base, mode: "daily", shownOn: "2026-12-05" })).toBe(true);
  expect(roundupDue({ ...base, mode: "onOpen" })).toBe(false);
  expect(roundupDue({ ...base, mode: "onOpen", opening: true })).toBe(true);
  expect(dayOf(Date.UTC(2026, 11, 6, 12))).toMatch(/^2026-12-0[56]$/);
});

/** The handlers as a client sees them: the services a read of a thread needs are not part of these tests. */
interface Handlers {
  readonly [MEMORY_BUDGET_WS_METHOD]: (
    input: MemoryBudgetRequest,
  ) => Effect.Effect<MemoryBudgetResult, TaskLeaseError>;
  readonly [MEMORY_MODELS_WS_METHOD]: (
    input: MemoryModelsRequest,
  ) => Effect.Effect<MemoryModelsView, TaskLeaseError>;
  readonly [MEMORY_ROUNDUP_WS_METHOD]: (
    input: MemoryRoundupRequest,
  ) => Effect.Effect<MemoryRoundupView, TaskLeaseError>;
}
const handlersFor = (person: Effect.Effect<boolean>) =>
  memoryChipRpcHandlers(person) as unknown as Handlers;

const asAgent = Effect.succeed(false);
const asPerson = Effect.succeed(true);

it.effect("only the person changes limits, models and the roundup; anyone reads", () =>
  Effect.gen(function* () {
    const agent = handlersFor(asAgent);
    const refused = { reason: "unavailable" };
    expect(
      yield* Effect.flip(
        agent[MEMORY_BUDGET_WS_METHOD]({ kind: "setLimits", warnPercent: 2, indexOnlyPercent: 4 }),
      ),
    ).toMatchObject(refused);
    expect(
      yield* Effect.flip(
        agent[MEMORY_MODELS_WS_METHOD]({ kind: "set", entries: [], sameProviderOnly: true }),
      ),
    ).toMatchObject(refused);
    expect(
      yield* Effect.flip(agent[MEMORY_ROUNDUP_WS_METHOD]({ kind: "set", mode: "daily" })),
    ).toMatchObject(refused);
    expect(yield* Effect.flip(agent[MEMORY_ROUNDUP_WS_METHOD]({ kind: "shown" }))).toMatchObject(
      refused,
    );
    // A read is open, and nothing the agent tried took effect.
    expect(yield* agent[MEMORY_BUDGET_WS_METHOD]({ kind: "limits" })).toMatchObject({
      budget: null,
      limits: { warnPercent: 5, indexOnlyPercent: 10 },
      ceiling: null,
    });
    expect((yield* agent[MEMORY_MODELS_WS_METHOD]({ kind: "read" })).entries).toEqual([]);
  }).pipe(Effect.provide(layers)),
);

it.effect("a person's limits and roundup mode are kept, and a ceiling holds the limits down", () =>
  Effect.gen(function* () {
    const person = handlersFor(asPerson);
    const invalid = yield* Effect.flip(
      person[MEMORY_BUDGET_WS_METHOD]({ kind: "setLimits", warnPercent: 9, indexOnlyPercent: 9 }),
    );
    expect(invalid).toMatchObject({ reason: "invalid" });
    const set = yield* person[MEMORY_BUDGET_WS_METHOD]({
      kind: "setLimits",
      warnPercent: 8,
      indexOnlyPercent: 30,
    });
    expect(set.limits).toEqual({ warnPercent: 8, indexOnlyPercent: 30 });
    const capped = yield* person[MEMORY_BUDGET_WS_METHOD]({ kind: "limits" }).pipe(
      Effect.provideService(MemoryBudgetCeiling, { warnPercent: 3, indexOnlyPercent: 12 }),
    );
    expect(capped).toMatchObject({
      limits: { warnPercent: 3, indexOnlyPercent: 12 },
      ceiling: { warnPercent: 3, indexOnlyPercent: 12 },
    });
    expect(yield* person[MEMORY_ROUNDUP_WS_METHOD]({ kind: "set", mode: "onOpen" })).toMatchObject({
      mode: "onOpen",
      due: false,
      count: 0,
    });
    expect(yield* person[MEMORY_ROUNDUP_WS_METHOD]({ kind: "shown" })).toMatchObject({
      mode: "onOpen",
    });
    // Settings reads the mode with no chat: nothing is due, and nothing waits to be shown.
    expect(
      yield* handlersFor(asAgent)[MEMORY_ROUNDUP_WS_METHOD]({ kind: "read", opening: true }),
    ).toMatchObject({ person: false, mode: "onOpen", due: false, count: 0, items: [] });
  }).pipe(Effect.provide(layers)),
);

const readLearning = (person: Effect.Effect<boolean>) =>
  Effect.map(
    handlersFor(person)[MEMORY_ROUNDUP_WS_METHOD]({ kind: "read", opening: false }),
    (view) => view.learning,
  );

const stateFile = Effect.fnUntraced(function* (...parts: Array<string>) {
  return (yield* Path.Path).join((yield* ServerConfig).stateDir, "banneret", ...parts);
});

it.effect("idle learning ships off, and the fade times ship at their defaults", () =>
  Effect.gen(function* () {
    expect(yield* readLearning(asAgent)).toEqual({
      idleLearning: false,
      idleMinutes: 30,
      captureOff: false,
      fade: defaultNoteFade,
    });
  }).pipe(Effect.provide(layers)),
);

it.effect("a person's learning settings are written to the files the server reads", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const roundup = handlersFor(asPerson)[MEMORY_ROUNDUP_WS_METHOD];
    yield* fs.makeDirectory(yield* stateFile(), { recursive: true });
    yield* fs.writeFileString(
      yield* stateFile("memory-capture.json"),
      '{"userMessages":4,"taskEnd":false}',
    );
    const idle = yield* roundup({ kind: "setIdleLearning", idleLearning: true, idleMinutes: 45 });
    expect(idle.learning).toMatchObject({ idleLearning: true, idleMinutes: 45 });
    // What the file already held is kept.
    expect(yield* readCaptureSettings).toEqual({
      enabled: true,
      userMessages: 4,
      taskEnd: false,
      idleLearning: true,
      idleMinutes: 45,
    });
    const fade = { staleDays: 10, archiveDays: 20, skillStaleDays: 30, skillArchiveDays: 40 };
    expect((yield* roundup({ kind: "setNoteFade", fade })).learning?.fade).toEqual(fade);
    expect(noteFadeFor(yield* stateFile("memory", "notes.sqlite"))).toEqual(fade);
    // A pair that would archive a note before it is stale is refused, and nothing changes.
    expect(
      yield* Effect.flip(roundup({ kind: "setNoteFade", fade: { ...fade, skillStaleDays: 40 } })),
    ).toMatchObject({ reason: "invalid" });
    expect((yield* readLearning(asPerson))?.fade).toEqual(fade);
  }).pipe(Effect.provide(layers)),
);

it.effect("only the person changes the learning settings", () =>
  Effect.gen(function* () {
    const agent = handlersFor(asAgent)[MEMORY_ROUNDUP_WS_METHOD];
    for (const change of [
      { kind: "setIdleLearning", idleLearning: true, idleMinutes: 5 },
      { kind: "setNoteFade", fade: { ...defaultNoteFade, staleDays: 1 } },
    ] as const)
      expect(yield* Effect.flip(agent(change))).toMatchObject({ reason: "unavailable" });
    expect(yield* readLearning(asAgent)).toMatchObject({
      idleLearning: false,
      fade: defaultNoteFade,
    });
  }).pipe(Effect.provide(layers)),
);

it.effect("a settings file that does not parse is left alone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const roundup = handlersFor(asPerson)[MEMORY_ROUNDUP_WS_METHOD];
    yield* fs.makeDirectory(yield* stateFile(), { recursive: true });
    const target = yield* stateFile("memory-capture.json");
    yield* fs.writeFileString(target, '{"userMessages":');
    expect(
      yield* Effect.flip(roundup({ kind: "setIdleLearning", idleLearning: true, idleMinutes: 30 })),
    ).toMatchObject({ reason: "failed" });
    expect(yield* fs.readFileString(target)).toBe('{"userMessages":');
    // The roundup still reads; only the learning settings are left out.
    const view = yield* roundup({ kind: "read", opening: false });
    expect(view.mode).toBe("off");
    expect(view.learning).toBeUndefined();
  }).pipe(Effect.provide(layers)),
);

it("names an entry by its instance and model", () => {
  expect(entryId(entry("codex_work", "gpt-mini"))).toBe("codex_work:gpt-mini");
});

it.effect("a budget that cannot be measured is index only, never under the limit", () =>
  Effect.gen(function* () {
    // A failed or crashed measure answers closed: only the index is sent, and the view says it is unmeasured.
    for (const failing of [Effect.fail("no access"), Effect.die("boom")]) {
      const view = yield* closedOnFailure(failing);
      expect(view).toEqual(unmeasuredBudget);
      expect(view).toMatchObject({ measured: false, state: "indexOnly" });
    }
    const limits = { warnPercent: 5, indexOnlyPercent: 10 };
    const bytes = { rules: 0, index: 0, summary: 0, paths: 0 };
    expect(budgetView({ bytes, window: 1000, limits }).measured).toBe(true);
  }),
);

/** A thread's memory access with only the layers ticked; reading a layer that is off would throw. */
const layersOf = (
  own: { notes: boolean; personal: boolean },
  bytes: { shared: number; own: number },
) =>
  ({
    notes: own.notes,
    personal: own.personal,
    open: (run: (store: { pathDeliveredBytes: () => number }) => number) =>
      own.notes
        ? Effect.succeed(run({ pathDeliveredBytes: () => bytes.shared }))
        : Effect.die("read a layer that is off"),
    openPersonal: (run: (store: { pathDeliveredBytes: () => number }) => number) =>
      own.personal
        ? Effect.succeed(run({ pathDeliveredBytes: () => bytes.own }))
        : Effect.die("read a layer that is off"),
  }) as never;

it.effect("path bytes skip a layer that is off and count Personal in a mixed read", () =>
  Effect.gen(function* () {
    const bytes = { shared: 400, own: 120 };
    expect(yield* pathBytesAcross(layersOf({ notes: true, personal: false }, bytes), thread)).toBe(
      400,
    );
    expect(yield* pathBytesAcross(layersOf({ notes: false, personal: true }, bytes), thread)).toBe(
      120,
    );
    expect(yield* pathBytesAcross(layersOf({ notes: true, personal: true }, bytes), thread)).toBe(
      520,
    );
    expect(yield* pathBytesAcross(layersOf({ notes: false, personal: false }, bytes), thread)).toBe(
      0,
    );
  }),
);

it.effect("the roundup keeps only notes whose chat belongs to this workspace", () =>
  Effect.gen(function* () {
    const here = ThreadId.make("here");
    const away = ThreadId.make("away");
    const gone = ThreadId.make("gone");
    const stores: Record<string, string | undefined> = { here: "ws-1", away: "ws-2" };
    const notes = [
      { key: "a", scope: "workspace", origin: { threadId: here } },
      { key: "b", scope: "personal", origin: { threadId: away } },
      { key: "c", scope: "personal", origin: { threadId: gone } },
      { key: "d", scope: "project" },
      { key: "e", scope: "personal" },
    ];
    const kept = yield* inWorkspace(notes, "ws-1", (t) => Effect.succeed(stores[t]));
    // A chat of another workspace, a chat that cannot be placed and an unplaceable Personal note are left out.
    expect(kept.map((n) => n.key)).toEqual(["a", "d"]);
    const failing = yield* inWorkspace(notes, "ws-1", () => Effect.fail("no access"));
    expect(failing.map((n) => n.key)).toEqual(["d"]);
  }),
);

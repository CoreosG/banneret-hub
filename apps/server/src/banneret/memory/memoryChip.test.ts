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
  type TaskLeaseError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import {
  budgetState,
  budgetView,
  effectiveLimits,
  MemoryBudgetCeiling,
  splitIndexBytes,
  tokensOf,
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
import { dayOf, roundupDue } from "./roundup.ts";
import { standingRulesLabel } from "./store.ts";
import { ThreadId } from "@t3tools/contracts";

const layers = ServerConfig.layerTest(process.cwd(), { prefix: "memory-chip-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const entry = (instance: string, model: string, local = false): MemoryModelInput => ({
  instanceId: ProviderInstanceId.make(instance),
  model,
  local,
});
const ok: EntryInfo = { driver: "claude", unavailable: null };
const thread = ThreadId.make("thread-1");

/** A provider side where `down` instances cannot answer and `drivers` names each instance's provider. */
const fakeAccess = (
  state: { down: Set<string>; own: string; calls: string[]; answer: ReadonlyArray<number> },
  drivers: Record<string, string>,
): MemoryModelAccess => ({
  info: (e) =>
    Effect.succeed({
      driver: drivers[e.instanceId],
      unavailable: state.down.has(e.instanceId) ? "Signed out." : null,
    }),
  own: () => Effect.succeed({ instanceId: "own", driver: state.own }),
  ask: (e) =>
    Effect.suspend(() => {
      state.calls.push(e.instanceId);
      return Effect.succeed({ same: state.answer } as never);
    }),
});

it("places the first entry that can answer as active and the rest as standby", () => {
  const entries = [entry("a", "m1"), entry("b", "m2"), entry("c", "m3")];
  const infoOf: EntryInfo[] = [{ driver: "claude", unavailable: "Signed out." }, ok, ok];
  expect(
    placeEntries({ entries, sameProviderOnly: false, ownDriver: "claude", infoOf }).map(
      (p) => p.status,
    ),
  ).toEqual(["unavailable", "active", "standby"]);
});

it("Same provider only skips other providers' entries, but not a local one", () => {
  const entries = [entry("a", "m1"), entry("b", "m2", true), entry("c", "m3")];
  const infoOf: EntryInfo[] = [
    { driver: "codex", unavailable: null },
    { driver: "ollama", unavailable: null },
    { driver: "claude", unavailable: null },
  ];
  const placed = placeEntries({ entries, sameProviderOnly: true, ownDriver: "claude", infoOf });
  expect(placed.map((p) => p.status)).toEqual(["skipped", "active", "standby"]);
  expect(placed[0]?.reason).toContain("Same provider only");
  // Without a chat nothing is skipped: the view alone does not know whose text would go.
  expect(
    placeEntries({ entries, sameProviderOnly: true, ownDriver: undefined, infoOf }).map(
      (p) => p.status,
    ),
  ).toEqual(["active", "standby", "standby"]);
});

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
    // No list yet: nobody can answer, so the caller keeps its word-overlap check.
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
  }).pipe(Effect.provide(layers)),
);

it("names an entry by its instance and model", () => {
  expect(entryId(entry("codex_work", "gpt-mini"))).toBe("codex_work:gpt-mini");
});

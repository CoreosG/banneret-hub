import { expect, it } from "@effect/vitest";
import { BANNERET_AUTO_BUDGET_WS_METHODS, type ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import type { Reading } from "../usageGuard/rules.ts";
import { autoBudgetRpcHandlers, localDay, makeAutoBudgets, planAuto } from "./AutoBudgets.ts";
import { makeRecipes, type RecipeRow } from "./Recipes.ts";

const origin = "https://relay.example.test";
const read = (percent: number): Reading =>
  ({ kind: "percent", percent, checkedAt: "2026-12-06T12:00:00Z", windows: [] }) as unknown as Reading;
const none: Reading = { kind: "unreadable" };
const model = (instanceId: string): ModelSelection => ({ instanceId, model: "m" }) as ModelSelection;

const accounts: Record<string, { reading: Reading; stopped: boolean; model?: ModelSelection }> = {
  a: { reading: read(50), stopped: false, model: model("a1") },
  b: { reading: read(20), stopped: false, model: model("b1") },
  gone: { reading: none, stopped: false, model: model("g1") },
  held: { reading: read(10), stopped: true, model: model("h1") },
  bare: { reading: read(10), stopped: false },
};
const list = (
  entries: Array<{ accountKey: string; on?: boolean; underPercent?: number }>,
  caps: Array<{ scope: string; cap: number | undefined; count: number }> = [],
) =>
  planAuto({
    caps,
    mode: "list",
    entries: entries.map((e) => ({ on: true, ...e })),
    lookup: (key) => accounts[key]!,
    selectionFor: (key) => accounts[key]!.model,
  });

it("a list takes the first account that is on, readable, not stopped, under its limit and has a model", () => {
  expect(
    list([
      { accountKey: "gone" },
      { accountKey: "held" },
      { accountKey: "bare" },
      { accountKey: "a", underPercent: 40 },
      { accountKey: "b", on: false },
      { accountKey: "b", underPercent: 30 },
    ]),
  ).toEqual({ kind: "accept", choice: { accountKey: "b", selection: model("b1") } });
});

it("waits for the owner's click, and says why, when no account qualifies", () => {
  const reason = (plan: ReturnType<typeof list>) => (plan.kind === "wait" ? plan.reason : "accepted");
  expect(reason(list([]))).toBe("no_account_on");
  expect(reason(list([{ accountKey: "a", on: false }]))).toBe("no_account_on");
  expect(reason(list([{ accountKey: "gone" }]))).toBe("unreadable");
  expect(reason(list([{ accountKey: "held" }]))).toBe("stopped");
  expect(reason(list([{ accountKey: "a", underPercent: 10 }]))).toBe("no_account_under_limit");
  expect(reason(list([{ accountKey: "bare" }]))).toBe("no_model");
  // An unreadable entry is skipped, not trusted: with every entry skipped nothing is accepted.
  expect(reason(list([{ accountKey: "gone" }, { accountKey: "held" }]))).toBe("no_account_under_limit");
});

it("a reached daily cap comes first, overall or an override's", () => {
  const ok = [{ accountKey: "b" }];
  expect(list(ok, [{ scope: "overall", cap: 3, count: 2 }]).kind).toBe("accept");
  expect(list(ok, [{ scope: "overall", cap: 3, count: 3 }])).toEqual({
    kind: "wait",
    reason: "daily_cap",
  });
  expect(
    list(ok, [
      { scope: "overall", cap: undefined, count: 99 },
      { scope: "r/person:p1", cap: 1, count: 1 },
    ]),
  ).toEqual({ kind: "wait", reason: "daily_cap" });
});

const own = (
  requireReadable: boolean,
  state: { reading: Reading; stopped: boolean },
  caps: Array<{ scope: string; cap: number | undefined; count: number }> = [],
) =>
  planAuto({
    caps,
    mode: "own",
    requireReadable,
    accountKey: "a",
    selection: model("a1"),
    ...state,
  });

it("an agent that is not a recipe waits when its usage cannot be read or its account is stopped", () => {
  expect(own(true, { reading: none, stopped: false })).toEqual({ kind: "wait", reason: "unreadable" });
  expect(own(true, { reading: read(99), stopped: true })).toEqual({ kind: "wait", reason: "stopped" });
  expect(own(true, { reading: read(99), stopped: false }).kind).toBe("accept");
  // A recipe with no list runs on its own account within the guard: unreadable is not a reason.
  expect(own(false, { reading: none, stopped: false }).kind).toBe("accept");
  expect(own(false, { reading: none, stopped: true })).toEqual({ kind: "wait", reason: "stopped" });
  // The cap applies to both.
  expect(own(true, { reading: read(1), stopped: false }, [{ scope: "overall", cap: 1, count: 1 }])).toEqual({
    kind: "wait",
    reason: "daily_cap",
  });
});

it("a day is the owner's local day", () => {
  const noon = Date.parse("2026-12-06T12:00:00");
  expect(localDay(noon)).toBe("2026-12-06");
  expect(localDay(noon + 24 * 3_600_000)).toBe("2026-12-07");
});

const recipe = (id: string): RecipeRow => ({
  origin,
  id,
  handle_id: "h_" + id,
  name: id,
  project_id: "project-1",
  model_instance: null,
  model: null,
  instructions: "Do it.",
  max_concurrent: 1,
  start_window_minutes: 15,
  max_per_hour: 6,
  ok_before_run: 0,
  posting: "now",
  check_presets: "[]",
  check_text: "",
});

it.effect("keeps lists, overrides and caps on this machine, and counts a question once", () =>
  Effect.gen(function* () {
    const store = yield* makeAutoBudgets;
    yield* (yield* makeRecipes).put(recipe("r1"));
    const now = Date.parse("2026-12-06T12:00:00");
    yield* store.setCap(origin, "", "", 5);
    yield* store.setRecipe(origin, {
      recipeId: "r1",
      accounts: [
        { accountKey: "a", on: true, underPercent: 40 },
        { accountKey: "b", on: false },
      ],
      overrides: [
        { requester: "person:p1", accounts: [{ accountKey: "b", on: true }], dailyCap: 2 },
        { requester: "role:staff", accounts: [] },
      ],
    });
    const got = yield* store.budgets(origin, now);
    expect(got.dailyCap).toBe(5);
    expect(got.recipes[0]).toMatchObject({
      recipeId: "r1",
      accounts: [
        { accountKey: "a", on: true, underPercent: 40 },
        { accountKey: "b", on: false },
      ],
      overrides: [
        { requester: "person:p1", dailyCap: 2, accounts: [{ accountKey: "b", on: true }] },
        { requester: "role:staff", accounts: [] },
      ],
    });
    // Counted once per ask and scope, however often the pass repeats; a new day starts again.
    yield* store.countAccepted(origin, now, "ask-1", ["overall", "r1/person:p1"]);
    yield* store.countAccepted(origin, now, "ask-1", ["overall", "r1/person:p1"]);
    yield* store.countAccepted(origin, now, "ask-2", ["overall"]);
    expect((yield* store.budgets(origin, now)).today).toEqual({
      overall: 2,
      overrides: { "r1/person:p1": 1, "r1/role:staff": 0 },
    });
    expect((yield* store.budgets(origin, now + 24 * 3_600_000)).today.overall).toBe(0);
    const caps = yield* store.capsFor(origin, now, { recipe: "r1", requester: "person:p1" });
    expect(caps).toEqual([
      { scope: "overall", cap: 5, count: 2 },
      { scope: "r1/person:p1", cap: 2, count: 1 },
    ]);
    // A budget source exists; deleting the recipe leaves none but the overall cap.
    expect(yield* store.hasSource(origin)).toBe(true);
    yield* store.clearRecipe(origin, "r1");
    expect((yield* store.budgets(origin, now)).recipes[0]).toMatchObject({ accounts: [], overrides: [] });
    yield* store.setCap(origin, "", "", null);
    expect(yield* store.hasSource(origin)).toBe(false);
    // The model a budget picked is kept for the run, and the reason for a card.
    yield* store.choose(origin, "ask-1", model("b1"));
    expect(yield* store.choiceOf(origin, "ask-1")).toEqual(model("b1"));
    expect(yield* store.choiceOf(origin, "ask-2")).toBeUndefined();
    yield* store.setWait(origin, "ask-3", "daily_cap");
    expect(yield* store.waits(origin)).toEqual([{ askId: "ask-3", reason: "daily_cap" }]);
    yield* store.clearWait(origin, "ask-3");
    expect(yield* store.waits(origin)).toEqual([]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("only a person reads or changes a budget, and a list is checked", () =>
  Effect.gen(function* () {
    const M = BANNERET_AUTO_BUDGET_WS_METHODS;
    const asAgent = yield* autoBudgetRpcHandlers(Effect.succeed(false));
    const person = yield* autoBudgetRpcHandlers(Effect.succeed(true));
    yield* (yield* makeRecipes).put(recipe("r1"));
    const denied: Array<Effect.Effect<unknown, { readonly code?: string }>> = [
      asAgent[M.get]({ relayOrigin: origin }),
      asAgent[M.waits]({ relayOrigin: origin }),
      asAgent[M.set]({ relayOrigin: origin, kind: "dailyCap", cap: 3 }),
      asAgent[M.set]({
        relayOrigin: origin,
        kind: "recipe",
        budget: { recipeId: "r1", accounts: [{ accountKey: "a", on: true }], overrides: [] },
      }),
    ];
    for (const attempt of denied) {
      const result = yield* Effect.result(attempt);
      expect(result._tag === "Failure" && result.failure.code).toBe("not_person");
    }
    expect((yield* person[M.get]({ relayOrigin: origin })).recipes[0]).toMatchObject({ accounts: [] });
    expect((yield* person[M.set]({ relayOrigin: origin, kind: "dailyCap", cap: 3 })).dailyCap).toBe(3);
    const twice = { accountKey: "a", on: true };
    expect(
      (yield* Effect.flip(
        person[M.set]({
          relayOrigin: origin,
          kind: "recipe",
          budget: { recipeId: "r1", accounts: [twice, twice], overrides: [] },
        }),
      )).code,
    ).toBe("invalid");
    expect(
      (yield* Effect.flip(
        person[M.set]({
          relayOrigin: origin,
          kind: "recipe",
          budget: { recipeId: "nope", accounts: [], overrides: [] },
        }),
      )).code,
    ).toBe("not_found");
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

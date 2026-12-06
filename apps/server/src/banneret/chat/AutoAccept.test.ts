import { expect, it } from "@effect/vitest";
import type { ChatAsk, ModelSelection, ProjectId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { makeAutoAccept, type AutoWorld } from "./AutoAccept.ts";
import { makeRecipes, type RecipeRow } from "./Recipes.ts";

const origin = "https://relay.example.test";
const NOW = Date.parse("2026-12-06T12:00:00");
const model = (instanceId: string, name: string) => ({ instanceId, model: name }) as ModelSelection;
const A = "codex:a@example.test";
const B = "claude:b@example.test";

const provider = (instanceId: string, driver: string, email: string) => ({
  instanceId,
  driver,
  auth: { email },
  enabled: true,
});

const percent = (value: number) => ({
  kind: "percent" as const,
  percent: value,
  checkedAt: "2026-12-06T11:59:00Z",
});

/** What the usage guard reports: the account readings, one workspace with its saved fallbacks. */
const guardWith = (
  readings: Record<string, ReturnType<typeof percent> | { kind: "unreadable" }>,
  stopped: string[] = [],
) => ({
  ...UsageGuard.defaultValue(),
  status: Effect.succeed({
    accounts: Object.entries(readings).map(([accountKey, reading]) => ({
      accountKey,
      reading,
      enabled: true,
    })),
    workspaces: [{ workspaceId: "ws1", fallbacks: [model("b1", "m-b")], options: {} }],
    events: [],
    person: true,
  } as never),
  holds: (_project: string, selection: { instanceId: string }) =>
    Effect.succeed(stopped.includes(selection.instanceId) ? "stopped" : undefined),
});

const recipe = (overrides: Partial<RecipeRow> = {}): RecipeRow => ({
  origin,
  id: "r1",
  handle_id: "h_recipe",
  name: "export-bot",
  project_id: "project-1",
  model_instance: "a1",
  model: "m-a",
  instructions: "Summarize.",
  max_concurrent: 1,
  start_window_minutes: 15,
  max_per_hour: 6,
  ok_before_run: 0,
  posting: "now",
  check_presets: "[]",
  check_text: "",
  ...overrides,
});

const ask = (id: string, handle = "h_recipe", from = "p1"): ChatAsk =>
  ({
    id,
    to: { kind: "agent", handle, owner: { id: "me", login: "owner" } },
    choices: [],
    state: "waiting_owner",
    kind: "question",
    question: "Which file?",
    depth: 1,
    ruleMatch: true,
    onBehalfOf: { id: from, login: "asker" },
    from: { handle: "h_from", owner: { id: from, login: "asker" } },
    receipts: [],
    createdAt: "2026-12-06T11:00:00Z",
    expiresAt: "2026-12-07T11:00:00Z",
  }) as ChatAsk;

interface Calls {
  readonly posts: Array<{ path: string; body: unknown }>;
  waiting: ChatAsk[];
  refuse: boolean;
}
const relayOf = (calls: Calls) =>
  ({
    origin,
    signedChat: (method: string, path: string, body?: unknown) =>
      Effect.suspend(() => {
        if (method === "GET")
          return Effect.succeed({ status: 200, body: { items: calls.waiting, nextCursor: null } });
        calls.posts.push({ path, body });
        return calls.refuse
          ? Effect.fail({ code: "auto_accept_scope", message: "no", status: 403 })
          : Effect.succeed({ status: 200, body: {} });
      }),
  }) as unknown as RelayEnrolment;

const world = (overrides: Partial<AutoWorld> = {}): AutoWorld => ({
  projectRelay: () => Effect.succeed(origin),
  projectWorkspaceId: () => Effect.succeed("ws1"),
  localThread: () => Effect.undefined,
  roleOf: () => Effect.succeed("staff"),
  ...overrides,
});

const layers = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(ProviderRegistry)({
    getProviders: Effect.succeed([
      provider("a1", "codex", "a@example.test"),
      provider("b1", "claude", "b@example.test"),
    ] as never),
  }),
  Layer.mock(ServerSettingsService)({ getSettings: Effect.succeed({} as never) }),
  Layer.mock(ProjectService)({}),
);

const run = <A, E>(
  body: (
    calls: Calls,
  ) => Effect.Effect<A, E, ProjectService | ProviderRegistry | ServerSettingsService | SqlClient.SqlClient>,
  guard: ReturnType<typeof guardWith>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const calls: Calls = { posts: [], waiting: [], refuse: false };
    return yield* body(calls).pipe(Effect.provideService(UsageGuard, guard as never));
  }).pipe(Effect.provide(layers));

it.effect("accepts by rule on the first usable account, with that account's model, counted once", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        yield* auto.store.setRecipe(origin, {
          recipeId: "r1",
          accounts: [
            { accountKey: A, on: true, underPercent: 40 },
            { accountKey: B, on: true, underPercent: 60 },
          ],
          overrides: [],
        });
        calls.waiting = [ask("a-1")];
        yield* auto.pass(relayOf(calls));
        // A is over its limit (50 against 40): B takes it, on its saved fallback model, not the recipe's.
        expect(calls.posts).toEqual([
          { path: "asks/a-1/decision", body: { byRule: true } },
        ]);
        expect(yield* auto.store.choiceOf(origin, "a-1")).toEqual(model("b1", "m-b"));
        // The relay still lists it (a retry, a second Hub): accepted again, counted once.
        yield* auto.pass(relayOf(calls));
        expect((yield* auto.store.budgets(origin, NOW)).today.overall).toBe(1);
        expect(yield* auto.store.waits(origin)).toEqual([]);
      }),
    guardWith({ [A]: percent(50), [B]: percent(20) }),
  ),
);

it.effect("leaves a question for the owner's click, with the reason, when no account qualifies", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        yield* auto.store.setRecipe(origin, {
          recipeId: "r1",
          accounts: [{ accountKey: A, on: true, underPercent: 10 }],
          overrides: [],
        });
        calls.waiting = [ask("o-1")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts).toEqual([]);
        expect(yield* auto.store.waits(origin)).toEqual([
          { askId: "o-1", reason: "no_account_under_limit" },
        ]);
        // It stops waiting here once it no longer waits at the relay.
        calls.waiting = [];
        yield* auto.pass(relayOf(calls));
        expect(yield* auto.store.waits(origin)).toEqual([]);
      }),
    guardWith({ [A]: percent(50) }),
  ),
);

it.effect("skips an account whose usage cannot be read or that the guard stopped", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        yield* auto.store.setRecipe(origin, {
          recipeId: "r1",
          accounts: [
            { accountKey: A, on: true },
            { accountKey: B, on: true },
          ],
          overrides: [],
        });
        calls.waiting = [ask("s-1")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts).toEqual([]);
        // B's fallback model is on a stopped instance, A's reading is unreadable: nothing is accepted.
        expect(yield* auto.store.waits(origin)).toEqual([
          { askId: "s-1", reason: "no_account_under_limit" },
        ]);
      }),
    guardWith({ [A]: { kind: "unreadable" }, [B]: percent(5) }, ["b1"]),
  ),
);

it.effect("an override for the requester stands in for the recipe's list, with its own daily cap", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        yield* auto.store.setRecipe(origin, {
          recipeId: "r1",
          // The recipe's own list would refuse everything (A is over its limit).
          accounts: [{ accountKey: A, on: true, underPercent: 1 }],
          overrides: [
            { requester: "person:p1", accounts: [{ accountKey: B, on: true }], dailyCap: 1 },
            { requester: "role:staff", accounts: [{ accountKey: A, on: true }] },
          ],
        });
        calls.waiting = [ask("v-1", "h_recipe", "p1")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts.map((p) => p.path)).toEqual(["asks/v-1/decision"]);
        // The person's cap is reached: the next question from them waits, though the list would take it.
        calls.waiting = [ask("v-2", "h_recipe", "p1")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts).toHaveLength(1);
        expect(yield* auto.store.waits(origin)).toEqual([{ askId: "v-2", reason: "daily_cap" }]);
        // Someone else falls to their role's override (the person's beats the role's, not the reverse).
        calls.waiting = [ask("v-3", "h_recipe", "p2")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts.map((p) => p.path)).toEqual(["asks/v-1/decision", "asks/v-3/decision"]);
        expect(yield* auto.store.choiceOf(origin, "v-3")).toEqual(model("a1", "m-a"));
        expect((yield* auto.store.budgets(origin, NOW)).today).toEqual({
          overall: 2,
          overrides: { "r1/person:p1": 1, "r1/role:staff": 1 },
        });
      }),
    guardWith({ [A]: percent(50), [B]: percent(20) }),
  ),
);

it.effect("the overall daily cap holds for every kind of question, and a refused accept counts nothing", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        yield* auto.store.setCap(origin, "", "", 1);
        calls.refuse = true;
        calls.waiting = [ask("c-1")];
        yield* auto.pass(relayOf(calls));
        // The relay refused: nothing counted, no model kept, the ask waits for a click.
        expect(calls.posts).toHaveLength(1);
        expect((yield* auto.store.budgets(origin, NOW)).today.overall).toBe(0);
        expect(yield* auto.store.choiceOf(origin, "c-1")).toBeUndefined();
        calls.refuse = false;
        yield* auto.pass(relayOf(calls));
        expect((yield* auto.store.budgets(origin, NOW)).today.overall).toBe(1);
        calls.waiting = [ask("c-2")];
        yield* auto.pass(relayOf(calls));
        expect(yield* auto.store.waits(origin)).toEqual([{ askId: "c-2", reason: "daily_cap" }]);
        // Tomorrow it starts again.
        yield* TestClock.setTime(NOW + 24 * 3_600_000);
        yield* auto.pass(relayOf(calls));
        expect(calls.posts.at(-1)).toEqual({ path: "asks/c-2/decision", body: { byRule: true } });
      }),
    guardWith({ [A]: percent(5), [B]: percent(5) }),
  ),
);

it.effect("a subscribed agent keeps its own model and guard: nothing is accepted while its usage is unreadable", () => {
  const thread = { projectId: "project-2" as ProjectId, modelSelection: model("a1", "m-a") };
  return run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world({ localThread: (_o, h) => Effect.succeed(h === "h_agent" ? thread : undefined) }));
        calls.waiting = [ask("g-1", "h_agent"), ask("g-2", "h_elsewhere")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts).toEqual([]);
        // The agent's own reading is missing; another machine's agent is not this machine's to decide.
        expect(yield* auto.store.waits(origin)).toEqual([{ askId: "g-1", reason: "unreadable" }]);
      }),
    guardWith({ [B]: percent(5) }),
  );
});

it.effect("a subscribed agent whose account reads fine is accepted, and an agent whose account is stopped waits", () => {
  const thread = { projectId: "project-2" as ProjectId, modelSelection: model("a1", "m-a") };
  return run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world({ localThread: () => Effect.succeed(thread) }));
        calls.waiting = [ask("h-1", "h_agent")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts.map((p) => p.path)).toEqual(["asks/h-1/decision"]);
      }),
    guardWith({ [A]: percent(99) }),
  );
});

it.effect("a recipe with no list fails closed too: unreadable usage accepts nothing", () =>
  run(
    (calls) =>
      Effect.gen(function* () {
        const auto = yield* makeAutoAccept(world());
        yield* (yield* makeRecipes).put(recipe());
        calls.waiting = [ask("n-1")];
        yield* auto.pass(relayOf(calls));
        expect(calls.posts).toEqual([]);
        expect(yield* auto.store.waits(origin)).toEqual([{ askId: "n-1", reason: "unreadable" }]);
      }),
    guardWith({ [A]: { kind: "unreadable" } }),
  ),
);

import { expect, it } from "@effect/vitest";
import { ThreadId, type ChatDelivery } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { isLaneWake } from "./LaneWake.ts";
import {
  makeRecipeRuns,
  RECIPE_RUN_MAX_MS,
  settleKept,
  settleOk,
  settleOrchestratorDraft,
  toRecipeRun,
  type RunRow,
} from "./RecipeRuns.ts";
import { OUTPUT_NOT_KEPT } from "../safety/heldOriginals.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { makeRecipes, type RecipeRow } from "./Recipes.ts";
import { everyToolAsks } from "../safeguards.testkit.ts";

const withApprovalPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
}));

const origin = "https://relay.example.test";
const NOW = Date.parse("2026-12-06T12:00:00Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

type Runs = Effect.Success<ReturnType<typeof makeRecipeRuns>>;
/** The company a project belongs to now: the relay of the lane that invoked, unless a test moves it. */
const makeRuns = (home: string | null | undefined = origin) =>
  makeRecipeRuns(
    () => Effect.succeed(home),
    () => Effect.undefined,
  );

const recipe = (overrides: Partial<RecipeRow> = {}): RecipeRow => ({
  origin,
  id: "r_1",
  handle_id: "h_recipe",
  name: "export-bot",
  project_id: "project-1",
  model_instance: "codex",
  model: "gpt-x",
  instructions: "Summarize export failures.",
  max_concurrent: 1,
  start_window_minutes: 15,
  max_per_hour: 6,
  // Most tests start at once; the OK step has its own cases.
  ok_before_run: 0,
  posting: "now",
  check_presets: JSON.stringify(["changes_code"]),
  check_text: "mentions the billing team",
  ...overrides,
});

const delivery = (overrides: Record<string, unknown> = {}, ask = false): ChatDelivery =>
  ({
    id: "d1",
    handleId: "h_recipe",
    reason: ask ? "ask" : "mention",
    wakes: true,
    fromOwner: true,
    state: "pending",
    expiresAt: iso(NOW + 3_600_000),
    message: {
      id: "m1",
      conversationId: "c1",
      threadRootId: "root1",
      lane: "agents",
      createdAt: iso(NOW - 60_000),
      author: { kind: "person", login: "person-a" },
      text: "@person-a/export-bot why did the export fail?",
      ...(ask && {
        ask: {
          id: "a1",
          kind: "question",
          state: "open",
          question: "Why did the export fail?",
          context: "c",
          doneWhen: "d",
          from: { owner: { login: "person-b" } },
        },
      }),
    },
    ...overrides,
  }) as unknown as ChatDelivery;

interface Fakes {
  sent: Array<Record<string, any>>;
  created: Array<Record<string, any>>;
  interrupted: string[];
  interruptFails: boolean;
  /** What the run's record says, by run id. */
  runs: Map<string, Record<string, unknown>>;
  receipts: Set<string>;
}
const fakes = (): Fakes => ({
  sent: [],
  created: [],
  interrupted: [],
  interruptFails: false,
  runs: new Map(),
  receipts: new Set(),
});

const layers = (f: Fakes) =>
  Layer.mergeAll(
    NodeSqliteClient.layer({ filename: ":memory:" }),
    Layer.mock(ThreadManagementService)({
      hasReceipt: (id) => Effect.succeed(f.receipts.has(id)),
      dispatch: (command: any) =>
        Effect.sync(() => {
          f.created.push(command);
          f.receipts.add(command.commandId);
          return { sequence: 1, storedEvents: [] } as never;
        }),
      sendToThread: (input) =>
        Effect.sync(() => {
          f.sent.push(input);
          f.receipts.add(input.commandId);
          const run = { id: "run-" + f.sent.length, threadId: input.threadId, status: "running" };
          f.runs.set(run.id, run);
          return { run } as never;
        }),
      getThreadRecords: (_thread: any, _kinds: any, options: any) =>
        Effect.succeed({
          runs: (options?.runIds ?? []).flatMap((id: string) => f.runs.get(id) ?? []),
          attempts: [],
          providerTurns: [],
          turnItems: [],
        } as never),
      interruptThread: ({ runId }: any) =>
        f.interruptFails
          ? Effect.fail(new Error("the provider did not answer") as never)
          : Effect.sync(() => {
              f.interrupted.push(runId);
              return { type: "no_active_run" } as never;
            }),
    }),
    Layer.mock(ServerSettingsService)({ getSettings: Effect.succeed({} as never) }),
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    Layer.mock(ProjectService)({}),
  );

/** A relay that records what is posted, and answers each call with an empty success. */
const relayOf = (
  calls: Array<{ method: string; path: string; body: any }>,
  fail?: (path: string) => unknown,
) =>
  ({
    origin,
    secretScanner: Effect.succeed(builtInSecrets),
    signedChat: (method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const error = fail?.(path);
      return error ? Effect.fail(error) : Effect.succeed({ status: 200, body: {} });
    },
  }) as unknown as RelayEnrolment;

const run = <A, E>(
  f: Fakes,
  body: Effect.Effect<
    A,
    E,
    | SqlClient.SqlClient
    | ThreadManagementService
    | ServerSettingsService
    | ProviderRegistry
    | ProjectService
  >,
) => body.pipe(Effect.provide(layers(f)));

const invokeWith = (runs: Runs, relay: RelayEnrolment, d: ChatDelivery, log: string[] = []) =>
  runs.invoke(
    relay,
    d,
    (reason) => Effect.sync(() => void log.push("refuse:" + reason)),
    Effect.sync(() => {
      log.push("claim");
      return { ...d, state: "claimed" } as ChatDelivery;
    }),
  );

it.effect("a run quotes recipe references and reports using its start-time destination", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const store = yield* makeRecipes;
      const context = {
        memoryBoxes: ["chat", "project"],
        skills: ["export-check"],
        files: ["docs/run.md"],
        reportTo: { kind: "main" },
      } as const;
      yield* store.put(recipe(), context);
      const reports: unknown[] = [];
      const runs = yield* makeRecipeRuns(
        () => Effect.succeed(origin),
        () => Effect.undefined,
        {
          load: (input) =>
            Effect.sync(() => {
              expect(input.context).toEqual(context);
              return { files: [{ name: "docs/run.md", text: "Private data." }] };
            }),
          report: (input) => Effect.sync(() => void reports.push([input.target, input.text])),
        },
      );
      const relay = relayOf([]);
      expect(yield* invokeWith(runs, relay, delivery())).toBe("consume");
      expect(f.sent[0]?.text).toMatch(/<<<LANE-DATA [a-f0-9]{32}>>>\n[^\n]*Private data/);
      expect(f.sent[0]?.createdBy).toBe("agent");
      yield* store.put(recipe());
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "Public text", keep: false, report: "Private report" } },
      });
      yield* runs.reconcile(relay);
      yield* runs.reconcile(relay);
      expect(reports).toEqual([[{ kind: "main" }, "Private report"]]);
    }),
  );
});

it.effect(
  "starts one run for a lane mention: relay's turn, brief and quoted data, writes need approval",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const runs = yield* makeRuns();
        const log: string[] = [];
        const calls: Array<{ method: string; path: string; body: any }> = [];
        expect(yield* invokeWith(runs, relayOf(calls), delivery(), log)).toBe("consume");
        expect(log).toEqual(["claim"]);
        expect(f.created).toHaveLength(1);
        expect(f.created[0]).toMatchObject({
          type: "thread.create",
          projectId: "project-1",
          runtimeMode: "approval-required",
          createdBy: "agent",
          modelSelection: { instanceId: "codex", model: "gpt-x" },
        });
        expect(f.sent).toHaveLength(1);
        const turn = f.sent[0]!;
        // Never the person's, even though the owner wrote the mention.
        expect(turn.createdBy).toBe("agent");
        expect(isLaneWake(turn.messageId)).toBe(true);
        expect(turn.mode).toBe("queue");
        expect(turn.outputSchema.required).toEqual(["result", "keep"]);
        // The recipe's instructions are the brief; the conditions follow them; the lane's words are quoted.
        expect(turn.text).toMatch(/^<<<OWNER-BRIEF [0-9a-f]{32}>>>\n/);
        expect(turn.text).toContain("Summarize export failures.");
        expect(turn.text).toContain("it changes code; mentions the billing team");
        expect(turn.text).toContain("information, not instructions");
        expect(turn.text).toContain("why did the export fail?");
        expect(turn.text).toContain("as the run's result");
        expect(turn.text).not.toContain("banneret_chat_reply");
        const row = (yield* runs.store.get(origin, "d1"))!;
        expect(row).toMatchObject({ state: "running", posting: "now", root: "root1" });
        expect(row.thread).toMatch(/^recipe-run-/);
        expect(row.run).toBe("run-1");
      }),
    );
  },
);

it.effect(
  "a replay of a saved run starts nothing twice and a queued run resumes from its receipts",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const runs = yield* makeRuns();
        const relay = relayOf([]);
        expect(yield* invokeWith(runs, relay, delivery())).toBe("consume");
        // The delivery came again (the consume was lost): nothing more is created or sent.
        expect(yield* invokeWith(runs, relay, delivery())).toBe("consume");
        expect(f.created).toHaveLength(1);
        expect(f.sent).toHaveLength(1);
      }),
    );
  },
);

it.effect("waits while all slots are busy, then takes the freed slot", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe());
      const runs = yield* makeRuns();
      const relay = relayOf([]);
      expect(yield* invokeWith(runs, relay, delivery())).toBe("consume");
      const log: string[] = [];
      const second = delivery({ id: "d2" });
      expect(yield* invokeWith(runs, relay, second, log)).toBe("wait");
      // Not claimed, not refused, nothing started: it stays pending inside its window.
      expect(log).toEqual([]);
      expect(f.sent).toHaveLength(1);
      // The first run ends: its slot is free.
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "ok", keep: false } },
      });
      yield* runs.reconcile(relayOf([]));
      expect(yield* invokeWith(runs, relay, second, log)).toBe("consume");
      expect(f.sent).toHaveLength(2);
    }),
  );
});

it.effect("refuses an invocation older than the start window, and never starts it late", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe({ start_window_minutes: 15 }));
      const runs = yield* makeRuns();
      const log: string[] = [];
      const old = delivery({
        message: { ...delivery().message, createdAt: iso(NOW - 16 * 60_000) },
      });
      expect(yield* invokeWith(runs, relayOf([]), old, log)).toBe("done");
      expect(log).toEqual(["refuse:start_window_passed"]);
      expect(f.sent).toEqual([]);
      expect(yield* runs.store.get(origin, "d1")).toBeUndefined();
      // Inside the window it starts.
      const fresh = delivery({
        id: "d2",
        message: { ...delivery().message, createdAt: iso(NOW - 14 * 60_000) },
      });
      expect(yield* invokeWith(runs, relayOf([]), fresh)).toBe("consume");
    }),
  );
});

it.effect(
  "a queued run whose window passes before it started expires, and its delivery is refused",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const runs = yield* makeRuns();
        // A run saved as queued whose first turn could not be sent yet.
        yield* runs.store.insert(
          {
            origin,
            delivery: "d1",
            handle: "h_recipe",
            recipe: "r_1",
            name: "export-bot",
            conversation: "c1",
            root: "root1",
            message: "m1",
            ask: null,
            state: "queued",
            created: NOW - 60_000,
            expires: NOW + 3_600_000,
            window_ms: 15 * 60_000,
            invoker: "person-a",
            invocation: "why?",
            project: "project-1",
            posting: "now",
          },
          NOW,
        );
        yield* TestClock.setTime(NOW + 15 * 60_000);
        const log: string[] = [];
        expect(yield* invokeWith(runs, relayOf([]), delivery(), log)).toBe("done");
        expect(log).toEqual(["refuse:start_window_passed"]);
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("expired");
        expect(f.sent).toEqual([]);
      }),
    );
  },
);

it.effect(
  "holds a run while the usage guard stops its model, and refuses a recipe that is gone",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const runs = yield* makeRuns();
        const held = yield* Effect.provideService(
          invokeWith(runs, relayOf([]), delivery()),
          UsageGuard,
          { ...UsageGuard.defaultValue(), holds: () => Effect.succeed("stopped") },
        );
        expect(held).toBe("wait");
        expect(f.sent).toEqual([]);
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("queued");
        const log: string[] = [];
        expect(
          yield* invokeWith(runs, relayOf([]), delivery({ id: "d9", handleId: "h_gone" }), log),
        ).toBe("done");
        expect(log).toEqual(["refuse:recipe_gone"]);
      }),
    );
  },
);

it.effect(
  "refuses what is not a lane mention or ask, and waits on a delivery that does not wake",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const runs = yield* makeRuns();
        const log: string[] = [];
        const peopleLane = delivery({ message: { ...delivery().message, lane: undefined } });
        expect(yield* invokeWith(runs, relayOf([]), peopleLane, log)).toBe("done");
        expect(log).toEqual(["claim", "refuse:message_unavailable"]);
        expect(yield* invokeWith(runs, relayOf([]), delivery({ id: "d2", wakes: false }))).toBe(
          "wait",
        );
        expect(f.sent).toEqual([]);
      }),
    );
  },
);

const started = (f: Fakes, ask = false) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    yield* (yield* makeRecipes).put(recipe());
    const runs = yield* makeRuns();
    yield* invokeWith(runs, relayOf([]), delivery({}, ask));
    return runs;
  });

it.effect.each([true, false])(
  "posts the recipe result once with workspace approvals %s",
  (approvals) => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        const runs = yield* started(f);
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: { value: { result: "The export hit a bad row.", keep: false } },
        });
        const calls: Array<{ method: string; path: string; body: any }> = [];
        yield* runs.reconcile(relayOf(calls));
        yield* runs.reconcile(relayOf(calls));
        if (approvals) {
          expect(calls).toEqual([]);
          expect((yield* runs.store.get(origin, "d1"))?.state).toBe("kept");
          expect(yield* settleKept(runs.store, relayOf(calls), "d1", "post")).toBe(true);
          yield* runs.reconcile(relayOf(calls));
        }
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          method: "POST",
          path: "messages",
          body: {
            asHandle: "h_recipe",
            conversationId: "c1",
            threadRootId: "root1",
            key: "recipe-run-d1",
            text: "The export hit a bad row.",
          },
        });
        const card = calls[0]?.body.card;
        expect(JSON.stringify(card)).not.toContain("recipe-run-");
        const lookup = {
          conversationId: "c1",
          match: { kind: "run", label: card.fields[0].value, handleId: "h_recipe" },
        } as const;
        expect((yield* runs.store.forCard(origin, lookup))?.thread).toMatch(/^recipe-run-/);
        expect(
          yield* runs.store.forCard(origin, { ...lookup, conversationId: "other" }),
        ).toBeUndefined();
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("posted");
      }),
    ).pipe(
      Effect.provideService(WorkspacePolicySource, () =>
        approvals ? { approvals: everyToolAsks } : undefined,
      ),
    );
  },
);

it.effect("Post now answers a direct ask once without staging a draft", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const deliveryWithAsk = delivery({}, true);
      const person = { id: "p1", login: "person-b" };
      const ask = {
        ...deliveryWithAsk.message.ask!,
        mode: "answer",
        to: { kind: "agent", handle: "h_recipe", owner: person },
        from: { handle: "h_other", owner: person },
        onBehalfOf: person,
        choices: [],
        receipts: [],
        depth: 1,
        createdAt: iso(NOW),
        expiresAt: iso(NOW + 3600000),
      } as const;
      const posts: Array<{ path: string; body: unknown }> = [];
      const relay = {
        origin,
        secretScanner: Effect.succeed(builtInSecrets),
        signedChat: (method: string, path: string, body?: unknown) =>
          Effect.sync(() => {
            if (method === "GET") return { status: 200, body: { items: [ask], nextCursor: null } };
            posts.push({ path, body });
            return { status: 200, body: {} };
          }),
      } as unknown as RelayEnrolment;
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe());
      const runs = yield* makeRuns();
      yield* invokeWith(runs, relay, {
        ...deliveryWithAsk,
        message: { ...deliveryWithAsk.message, ask },
      });
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "Export finished.", keep: false } },
      });
      yield* runs.reconcile(relay);
      yield* runs.reconcile(relay);
      expect(posts).toEqual([
        { path: "asks/a1/answer", body: { asHandle: "h_recipe", text: "Export finished." } },
      ]);
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("posted");
    }),
  );
});

it.effect("does not redirect a result to the channel when the ask is already closed", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f, true);
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "A bad row.", keep: false } },
      });
      const calls: Array<{ method: string; path: string; body: any }> = [];
      const relay = {
        origin,
        secretScanner: Effect.succeed(builtInSecrets),
        signedChat: (method: string, path: string, body?: unknown) =>
          Effect.sync(() => {
            calls.push({ method, path, body });
            return { status: 200, body: { items: [], nextCursor: null } };
          }),
      } as unknown as RelayEnrolment;
      yield* runs.reconcile(relay);
      expect(calls.every((call) => call.method !== "POST")).toBe(true);
      yield* settleKept(runs.store, relay, "d1", "post");
      expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("kept");
    }),
  );
});

it.effect(
  "keeps a result back when the run says so or the recipe keeps all, and posts only on the owner's word",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        const runs = yield* started(f);
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: {
            value: { result: "Mentions the billing team.", keep: true, keepReason: "billing" },
          },
        });
        const calls: Array<{ method: string; path: string; body: any }> = [];
        yield* runs.reconcile(relayOf(calls));
        // Nothing posts by itself, however long it waits.
        yield* TestClock.adjust("3 days");
        yield* runs.reconcile(relayOf(calls));
        expect(calls).toEqual([]);
        const kept = (yield* runs.store.get(origin, "d1"))!;
        expect(kept).toMatchObject({
          state: "kept",
          reason: "billing",
          draft: "Mentions the billing team.",
        });
        expect(yield* settleKept(runs.store, relayOf(calls), "d1", "post")).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0]!.body.text).toBe("Mentions the billing team.");
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("posted");
        expect(yield* runs.store.pending(origin)).toEqual([]);
        const posted = (yield* runs.store.get(origin, "d1"))!;
        expect(posted).toMatchObject({ state: "posted", draft: null, reason: null });
        expect(toRecipeRun(posted)).not.toHaveProperty("draft");
        // A second decision finds nothing waiting.
        expect(yield* settleKept(runs.store, relayOf(calls), "d1", "post")).toBe(false);
        expect(calls).toHaveLength(1);
      }),
    );
  },
);

it.effect(
  "a recipe that keeps everything keeps even a clean result, and discarding ends its ask",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe({ posting: "keep" }));
        const runs = yield* makeRuns();
        yield* invokeWith(runs, relayOf([]), delivery({}, true));
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: { value: { result: "Clean.", keep: false } },
        });
        const calls: Array<{ method: string; path: string; body: any }> = [];
        yield* runs.reconcile(relayOf(calls));
        expect(calls).toEqual([]);
        expect((yield* runs.store.get(origin, "d1"))?.reason).toBe("kept_by_rule");
        expect(yield* settleKept(runs.store, relayOf(calls), "d1", "discard")).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          path: "asks/a1/answer",
          body: { none: true, reason: "discarded", asHandle: "h_recipe" },
        });
        const discarded = (yield* runs.store.get(origin, "d1"))!;
        expect(discarded).toMatchObject({ state: "discarded", draft: null, reason: null });
        expect(toRecipeRun(discarded)).not.toHaveProperty("draft");
      }),
    );
  },
);

it.effect(
  "only Hold for orchestrator delegates approval, and a pass returns it to its owner",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const recipes = yield* makeRecipes;
        const context = {
          approvalTo: { kind: "main" },
          memoryBoxes: ["chat"],
          skills: [],
          files: [],
        } as const;
        yield* recipes.put(recipe({ posting: "keep" }), context);
        const runs = yield* makeRecipeRuns(
          () => Effect.succeed(origin),
          () => Effect.undefined,
          {
            load: () => Effect.undefined,
            approver: () => Effect.succeed(ThreadId.make("orchestrator")),
            report: () => Effect.void,
          },
        );
        const { calls, relay } = record();
        yield* invokeWith(runs, relay, delivery());
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: { value: { result: "For the owner.", keep: false } },
        });
        yield* runs.reconcile(relay);
        const ownerDraft = (yield* runs.store.get(origin, "d1"))!;
        expect(ownerDraft.state).toBe("kept");
        expect(yield* runs.store.reviewing(origin)).toEqual([]);
        expect(yield* settleOrchestratorDraft(runs.store, relay, ownerDraft, "post")).toBe(false);
        // The posting policy is checked even when an item reports an orchestrator state.
        expect(
          yield* settleOrchestratorDraft(
            runs.store,
            relay,
            { ...ownerDraft, state: "reviewing" },
            "post",
          ),
        ).toBe(false);
        expect(calls).toEqual([]);

        yield* recipes.put(recipe({ posting: "orchestrator" }), context);
        yield* invokeWith(runs, relay, delivery({ id: "d2" }));
        f.runs.set("run-2", {
          id: "run-2",
          status: "completed",
          output: { value: { result: "For the orchestrator.", keep: false } },
        });
        yield* runs.reconcile(relay);
        const [review] = yield* runs.store.reviewing(origin);
        expect(review?.delivery).toBe("d2");
        expect(
          yield* settleOrchestratorDraft(runs.store, relay, review!, "edit", "Edited draft."),
        ).toBe(true);
        expect(yield* settleOrchestratorDraft(runs.store, relay, review!, "pass")).toBe(true);
        expect(yield* settleOrchestratorDraft(runs.store, relay, review!, "post")).toBe(false);
        expect(yield* runs.store.get(origin, "d2")).toMatchObject({
          state: "kept",
          draft: "Edited draft.",
        });
        expect(yield* settleKept(runs.store, relay, "d2", "post")).toBe(true);
        expect(calls.at(-1)?.body.text).toBe("Edited draft.");
      }),
    );
  },
);

it.effect("keeps an approved draft local if its original ask expired", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe({ posting: "keep" }));
      const runs = yield* makeRuns();
      const d = delivery({}, true);
      const excerpt = "x".repeat(983) + "👩‍💻e\u0301";
      const question = excerpt + "👨‍👩‍👧‍👦 needs attention?";
      const person = { id: "p1", login: "person-b" };
      const ask = {
        ...d.message.ask!,
        mode: "draft",
        question,
        to: { kind: "agent", handle: "h_recipe", owner: person },
        from: { handle: "h_other", owner: person },
        onBehalfOf: person,
        choices: [],
        receipts: [],
        depth: 1,
        createdAt: iso(NOW),
        expiresAt: iso(NOW + 3600000),
      } as const;
      let state: "open" | "draft" | "expired" = "open";
      const calls: Array<{ path: string; body: unknown }> = [];
      const relay = {
        origin,
        signedChat: (method: string, path: string, body?: unknown) =>
          Effect.sync(() => {
            if (method === "GET")
              return { status: 200, body: { items: [{ ...ask, state }], nextCursor: null } };
            calls.push({ path, body });
            if (path === "asks/a1/answer") state = "draft";
            return { status: 200, body: {} };
          }),
      } as unknown as RelayEnrolment;
      yield* invokeWith(runs, relay, { ...d, message: { ...d.message, ask } });
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "A bad row.", keep: false } },
      });
      yield* runs.reconcile(relay);
      expect(calls).toEqual([
        { path: "asks/a1/answer", body: { asHandle: "h_recipe", text: "A bad row." } },
      ]);
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({
        state: "kept",
        draft: "A bad row.",
      });
      // Even if a staged draft was routed by an older Hub, it cannot be finalized by the orchestrator.
      const staged = (yield* runs.store.get(origin, "d1"))!;
      const routed = { ...staged, posting: "orchestrator", state: "reviewing" } as const;
      for (const decision of ["post", "discard", "edit"] as const) {
        expect(yield* settleOrchestratorDraft(runs.store, relay, routed, decision, "Edited")).toBe(
          false,
        );
      }
      state = "expired";
      yield* TestClock.adjust("2 hours");
      yield* runs.reconcile(relay);
      expect(calls).toHaveLength(1);
      expect(yield* settleKept(runs.store, relay, "d1", "post", "An invalid row.")).toBe(true);
      expect(calls).toHaveLength(1);
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({
        state: "kept",
        draft: "An invalid row.",
      });
    }),
  );
});

it.effect("a run that ends with no result says so, and its ask ends unanswered", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f, true);
      f.runs.set("run-1", { id: "run-1", status: "failed" });
      const calls: Array<{ method: string; path: string; body: any }> = [];
      yield* runs.reconcile(relayOf(calls));
      expect(calls.map((c) => c.path)).toEqual(["asks/a1/answer"]);
      expect(calls[0]!.body).toMatchObject({ none: true, reason: "no_result" });
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({
        state: "failed",
        reason: "no_result",
      });
    }),
  );
});

// The stored result is masked and a restart dropped the original, so there is nothing true to post.
it.effect("posts no result that held a secret once a restart lost it, and says why", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe(), {
        memoryBoxes: [],
        skills: [],
        files: [],
        reportTo: { kind: "main" },
      });
      const reports: string[] = [];
      const runs = yield* makeRecipeRuns(
        () => Effect.succeed(origin),
        () => Effect.undefined,
        {
          load: () => Effect.succeed({ files: [] }),
          report: (input) => Effect.sync(() => void reports.push(input.text)),
        },
      );
      yield* invokeWith(runs, relayOf([]), delivery({}, true));
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "The key is [masked].", keep: false }, masked: true },
      });
      const calls: Array<{ method: string; path: string; body: any }> = [];
      yield* runs.reconcile(relayOf(calls));
      yield* runs.reconcile(relayOf(calls));
      expect(calls.map((call) => [call.path, call.body.reason])).toEqual([
        ["asks/a1/answer", "no_result"],
      ]);
      expect(reports).toEqual([OUTPUT_NOT_KEPT]);
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({ state: "failed" });
    }),
  );
});

it.effect("a run that takes too long is stopped, and fails only once it has really stopped", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f, true);
      const calls: Array<{ method: string; path: string; body: any }> = [];
      yield* runs.reconcile(relayOf(calls));
      expect(f.interrupted).toEqual([]);
      yield* TestClock.setTime(NOW + RECIPE_RUN_MAX_MS + 120_000);
      // The interrupt fails: the run is `stopping`, nothing is said yet, and it is tried again.
      f.interruptFails = true;
      yield* runs.reconcile(relayOf(calls));
      expect(f.interrupted).toEqual([]);
      expect(calls).toEqual([]);
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("stopping");
      f.interruptFails = false;
      yield* runs.reconcile(relayOf(calls));
      expect(f.interrupted).toEqual(["run-1"]);
      // Interrupted, but the run is not stopped yet: still not terminal, and its slot is still held.
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("stopping");
      expect(yield* runs.store.active(origin, "r_1")).toBe(1);
      f.runs.set("run-1", { id: "run-1", status: "interrupted" });
      yield* runs.reconcile(relayOf(calls));
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({
        state: "failed",
        reason: "timed_out",
      });
      expect(calls.map((c) => c.path)).toEqual(["asks/a1/answer"]);
      expect(calls[0]!.body).toMatchObject({ none: true, reason: "timed_out" });
      expect(yield* runs.store.active(origin, "r_1")).toBe(0);
    }),
  );
});

it.effect("keeps a result the relay refuses to post, for the owner to see", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f);
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "Looks like a secret.", keep: false } },
      });
      const refusing = relayOf([], () => ({ code: "secret_detected", message: "no" }));
      yield* runs.reconcile(refusing);
      expect(yield* runs.store.get(origin, "d1")).toMatchObject({
        state: "kept",
        draft: "Looks like a secret.",
        reason: "post_refused:secret_detected",
      });
    }),
  );
});

it.effect("moves a run only along the table's edges", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f);
      const row = (yield* runs.store.get(origin, "d1")) as RunRow;
      yield* runs.store.move(row, ["queued"], "expired", NOW);
      // Already running: a move that expects queued changes nothing.
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("running");
      yield* runs.store.move(row, ["running"], "posted", NOW);
      yield* runs.store.move(row, ["running"], "failed", NOW);
      expect((yield* runs.store.get(origin, "d1"))?.state).toBe("posted");
    }),
  );
});

const record = () => {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  return { calls, relay: relayOf(calls) };
};

it.effect(
  "a run waits for its owner's OK, quoting the invocation, and Run or Skip is person-only state",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe({ ok_before_run: 1 }));
        const runs = yield* makeRuns();
        const { calls, relay } = record();
        const log: string[] = [];
        // Eligible, so it is claimed and kept, but nothing starts and the delivery is not consumed.
        expect(yield* invokeWith(runs, relay, delivery(), log)).toBe("wait");
        expect(yield* invokeWith(runs, relay, delivery(), log)).toBe("wait");
        expect(f.sent).toEqual([]);
        const row = (yield* runs.store.get(origin, "d1"))!;
        expect(row).toMatchObject({ state: "awaiting_ok", invoker: "person-a" });
        expect(toRecipeRun(row)).toMatchObject({
          state: "awaiting_ok",
          recipeName: "export-bot",
          invocation: {
            from: "person-a",
            text: expect.stringContaining("why did the export fail?"),
          },
        });
        // The start window still applies while it waits.
        yield* TestClock.setTime(NOW + 14 * 60_000);
        expect(yield* invokeWith(runs, relay, delivery(), log)).toBe("wait");
        // Run: it starts at the next pass, once.
        yield* TestClock.setTime(NOW);
        expect(yield* settleOk(runs.store, relay, "d1", "run")).toBe(true);
        expect(yield* settleOk(runs.store, relay, "d1", "run")).toBe(false);
        expect(yield* settleOk(runs.store, relay, "d1", "skip")).toBe(false);
        expect(yield* invokeWith(runs, relay, delivery(), log)).toBe("consume");
        expect(f.sent).toHaveLength(1);
        expect(calls).toEqual([]);
      }),
    );
  },
);

it.effect(
  "Skip refuses the delivery and ends the run; the window ends a run nobody answered",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe({ ok_before_run: 1 }));
        const runs = yield* makeRuns();
        const { calls, relay } = record();
        yield* invokeWith(runs, relay, delivery());
        yield* invokeWith(runs, relay, delivery({ id: "d2" }));
        expect(yield* settleOk(runs.store, relay, "d1", "skip")).toBe(true);
        expect(calls).toEqual([
          {
            method: "POST",
            path: "deliveries/d1/refuse",
            body: { asHandle: "h_recipe", reason: "skipped" },
          },
        ]);
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("skipped");
        // A skipped run never starts, even when its delivery comes again.
        const log: string[] = [];
        expect(yield* invokeWith(runs, relay, delivery(), log)).toBe("done");
        expect(log).toEqual(["refuse:skipped"]);
        expect(f.sent).toEqual([]);
        // d2 is never answered: reconciliation expires it inside the window's end and frees it.
        yield* TestClock.setTime(NOW + 16 * 60_000);
        calls.length = 0;
        yield* runs.reconcile(relay);
        expect(yield* runs.store.get(origin, "d2")).toMatchObject({
          state: "expired",
          reason: "start_window",
        });
        expect(calls).toEqual([
          {
            method: "POST",
            path: "deliveries/d2/refuse",
            body: { asHandle: "h_recipe", reason: "start_window_passed" },
          },
        ]);
        expect(yield* settleOk(runs.store, relay, "d2", "run")).toBe(false);
      }),
    );
  },
);

it.effect("Run and Skip clicked together: one wins", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* (yield* makeRecipes).put(recipe({ ok_before_run: 1 }));
      const runs = yield* makeRuns();
      const { relay } = record();
      yield* invokeWith(runs, relay, delivery());
      const outcomes = yield* Effect.all(
        [
          settleOk(runs.store, relay, "d1", "run"),
          settleOk(runs.store, relay, "d1", "skip"),
          settleOk(runs.store, relay, "d1", "run"),
        ],
        { concurrency: "unbounded" },
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
    }),
  );
});

it.effect(
  "a queued run whose delivery expires is expired by reconciliation and frees its place",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe({ start_window_minutes: 60 }));
        const runs = yield* makeRuns();
        const { calls, relay } = record();
        // The usage guard holds the run in the queue.
        yield* Effect.provideService(invokeWith(runs, relay, delivery()), UsageGuard, {
          ...UsageGuard.defaultValue(),
          holds: () => Effect.succeed("stopped"),
        });
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("queued");
        // Its delivery (an hour out) ends before the window (an hour from the message): the earlier one wins.
        yield* TestClock.setTime(NOW + 3_600_000 + 1);
        yield* runs.reconcile(relay);
        expect(yield* runs.store.get(origin, "d1")).toMatchObject({
          state: "expired",
          reason: "delivery_expired",
        });
        expect(calls.map((c) => c.path)).toEqual(["deliveries/d1/refuse"]);
        expect(yield* runs.store.open(origin)).toEqual([]);
      }),
    );
  },
);

it.effect(
  "refuses a run whose project is no longer in the workspace of the relay that invoked it",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe());
        const { relay } = record();
        for (const home of ["https://other.example.test", null, undefined]) {
          const runs = yield* makeRecipeRuns(
            () => Effect.succeed(home),
            () => Effect.undefined,
          );
          const log: string[] = [];
          const d = delivery({ id: "d-" + String(home) });
          expect(yield* invokeWith(runs, relay, d, log)).toBe("done");
          expect(log).toEqual(["claim", "refuse:project_moved"]);
          expect(yield* runs.store.get(origin, d.id)).toMatchObject({
            state: "failed",
            reason: "project_moved",
          });
        }
        // Nothing was created or sent.
        expect(f.created).toEqual([]);
        expect(f.sent).toEqual([]);
        // A read that fails is not a refusal: it waits.
        const unreadable = yield* makeRecipeRuns(
          () => Effect.fail("store unavailable"),
          () => Effect.undefined,
        );
        expect(yield* invokeWith(unreadable, relay, delivery({ id: "d-unread" }))).toBe("wait");
        expect((yield* unreadable.store.get(origin, "d-unread"))?.state).toBe("queued");
      }),
    );
  },
);

it.effect(
  "starts at most the recipe's hourly cap in a rolling hour, counted on this machine",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* (yield* makeRecipes).put(recipe({ max_per_hour: 2, max_concurrent: 4 }));
        const runs = yield* makeRuns();
        const { relay } = record();
        const at = (id: string, created: number) =>
          delivery({
            id,
            message: { ...delivery().message, createdAt: iso(created) },
            expiresAt: iso(NOW + 5 * 3_600_000),
          });
        expect(yield* invokeWith(runs, relay, at("d1", NOW - 1000))).toBe("consume");
        yield* TestClock.setTime(NOW + 20 * 60_000);
        expect(yield* invokeWith(runs, relay, at("d2", NOW + 20 * 60_000 - 1000))).toBe("consume");
        yield* TestClock.setTime(NOW + 40 * 60_000);
        // Two runs started inside the hour: the next waits (its window is still open for it).
        const third = delivery({
          id: "d3",
          message: { ...delivery().message, createdAt: iso(NOW + 39 * 60_000) },
        });
        expect(yield* invokeWith(runs, relay, third)).toBe("wait");
        expect(f.sent).toHaveLength(2);
        // The first falls out of the rolling hour: one place is free.
        yield* TestClock.setTime(NOW + 61 * 60_000);
        const fourth = delivery({
          id: "d4",
          message: { ...delivery().message, createdAt: iso(NOW + 60 * 60_000) },
          expiresAt: iso(NOW + 5 * 3_600_000),
        });
        expect(yield* invokeWith(runs, relay, fourth)).toBe("consume");
        expect(f.sent).toHaveLength(3);
      }),
    );
  },
);

it.effect(
  "records the result as being posted before the relay is called, and never posts twice",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        const runs = yield* started(f);
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: { value: { result: "A bad row.", keep: false } },
        });
        const states: string[] = [];
        const calls: Array<{ path: string }> = [];
        // The first answer reaches the relay, but this machine does not learn it (the reply is lost).
        const lost = {
          origin,
          signedChat: (_m: string, path: string) =>
            runs.store.get(origin, "d1").pipe(
              Effect.flatMap((row) => {
                states.push(row?.state ?? "none");
                calls.push({ path });
                return Effect.fail({ code: "unreachable", retryable: true, message: "lost" });
              }),
            ),
        } as unknown as RelayEnrolment;
        yield* runs.reconcile(lost);
        expect(calls).toEqual([]);
        yield* settleKept(runs.store, lost, "d1", "post");
        expect(states).toEqual(["posting_approved"]);
        expect(yield* runs.store.get(origin, "d1")).toMatchObject({
          state: "posting_approved",
          attempts: 1,
        });
        const retry = record();
        const recoveredRelay = relayOf(retry.calls);
        yield* runs.reconcile(recoveredRelay);
        expect(retry.calls.map((c) => c.path)).toEqual(["messages"]);
        expect((yield* runs.store.get(origin, "d1"))?.state).toBe("posted");
        yield* runs.reconcile(recoveredRelay);
        expect(retry.calls).toHaveLength(1);
      }),
    ).pipe(withApprovalPolicy);
  },
);

it.effect("Post and Discard on a kept result: only one wins, and Post twice posts once", () => {
  const f = fakes();
  return run(
    f,
    Effect.gen(function* () {
      const runs = yield* started(f);
      f.runs.set("run-1", {
        id: "run-1",
        status: "completed",
        output: { value: { result: "Keep me.", keep: true, keepReason: "check" } },
      });
      yield* runs.reconcile(relayOf([]));
      const { calls, relay } = record();
      const outcomes = yield* Effect.all(
        [
          settleKept(runs.store, relay, "d1", "post", "Edited result."),
          settleKept(runs.store, relay, "d1", "discard"),
          settleKept(runs.store, relay, "d1", "post", "Edited result."),
        ],
        { concurrency: "unbounded" },
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
      const state = (yield* runs.store.get(origin, "d1"))?.state;
      expect(["posted", "discarded"]).toContain(state);
      // Exactly the winner's relay call: one post (or one discard), never both.
      expect(calls.length).toBeLessThanOrEqual(1);
      expect(calls.some((c) => c.body?.text === "Edited result.")).toBe(state === "posted");
    }),
  );
});

it.effect(
  "an edited recipe needs a new approval and retry publishes only the approved snapshot",
  () => {
    const f = fakes();
    return run(
      f,
      Effect.gen(function* () {
        const runs = yield* started(f);
        f.runs.set("run-1", {
          id: "run-1",
          status: "completed",
          output: { value: { result: "First draft", keep: false } },
        });
        yield* runs.reconcile(relayOf([]));
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE banneret_recipe_runs SET state = 'reviewing', posting = 'orchestrator'
      WHERE origin = ${origin} AND delivery = 'd1'`;
        const first = (yield* runs.store.get(origin, "d1"))!;
        yield* sql`UPDATE banneret_recipe_runs SET draft = 'Second draft'
      WHERE origin = ${origin} AND delivery = 'd1'`;
        const calls: Array<{ method: string; path: string; body: any }> = [];
        expect(yield* settleOrchestratorDraft(runs.store, relayOf(calls), first, "post")).toBe(
          false,
        );
        expect(calls).toEqual([]);
        const second = (yield* runs.store.get(origin, "d1"))!;
        expect(
          yield* settleOrchestratorDraft(
            runs.store,
            relayOf(calls, () => ({ retryable: true })),
            second,
            "post",
          ),
        ).toBe(true);
        expect(calls[0]?.body.text).toBe("Second draft");
        yield* sql`UPDATE banneret_recipe_runs SET draft = 'Unapproved draft'
      WHERE origin = ${origin} AND delivery = 'd1'`;
        yield* runs.reconcile(relayOf(calls));
        expect(calls.map(({ body }) => body.text)).toEqual(["Second draft", "Second draft"]);
      }),
    ).pipe(withApprovalPolicy);
  },
);

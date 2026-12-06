// Banneret Hub: this machine accepts a question that matched an auto rule when a budget allows it (part K,
// R76 to R83). Each pass reads the owner's waiting questions marked `ruleMatch`, plans each against the budgets
// (see AutoBudgets.ts), and accepts by rule through a signed request. A question this machine does not own, or
// that no budget allows, is left for the owner's click; a reason is kept here for its card, never sent anywhere.
import {
  ProjectId,
  type ChatAsk,
  type ChatAsks,
  type LenientPage,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { accountKeysOf, type Reading } from "../usageGuard/rules.ts";
import { modelForNewThread } from "../Orchestrator.ts";
import {
  makeAutoBudgets,
  OVERRIDE_PRECEDENCE,
  planAuto,
  type AutoBudgetStore,
  type AutoPlan,
} from "./AutoBudgets.ts";
import { readAsks } from "./lenient.ts";
import { makeRecipes } from "./Recipes.ts";

/** What the evaluation needs from the rest of the server, so a test can stand in for each. */
export interface AutoWorld {
  /** The relay of the company a project belongs to now. */
  readonly projectRelay: (project: ProjectId) => Effect.Effect<string | null | undefined>;
  /** The company workspace of a project, whose saved fallbacks name the account's own model. */
  readonly projectWorkspaceId: (project: ProjectId) => Effect.Effect<string | undefined>;
  /** A thread of this machine that works for this relay's company, by its handle; none for anything else. */
  readonly localThread: (
    relayOrigin: string,
    handle: string,
  ) => Effect.Effect<
    { readonly projectId: ProjectId; readonly modelSelection: ModelSelection } | undefined
  >;
  /** The requester's role id, read only when a role override exists. */
  readonly roleOf: (relay: RelayEnrolment, personId: string) => Effect.Effect<string | undefined>;
}

/** Who asked, as an override names them: the person, the agent, the role. */
const requesterKeys = (ask: ChatAsk, role: string | undefined) => ({
  person: "person:" + ask.from.owner.id,
  agent: "agent:" + ask.from.handle,
  role: role === undefined ? undefined : "role:" + role,
});

export type AutoOutcome =
  | { readonly kind: "foreign" }
  | { readonly kind: "plan"; readonly plan: AutoPlan; readonly scopes: ReadonlyArray<string> };

export const makeAutoAccept = Effect.fn("AutoAccept.make")(function* (world: AutoWorld) {
    const store = yield* makeAutoBudgets;
    const recipes = yield* makeRecipes;
    // The services that choose a default model, read once so a pass needs nothing more later.
    const modelContext = yield* Effect.context<
      ServerSettingsService | ProviderRegistry | ProjectService
    >();
    const registry = yield* ProviderRegistry;

    /** One waiting question, planned against the budgets of whoever it is for. */
    const evaluate = Effect.fn("AutoAccept.evaluate")(function* (
      relay: RelayEnrolment,
      ask: ChatAsk,
      handle: string,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const guard = yield* UsageGuard;
      const providers = yield* registry.getProviders;
      // A provider that has not reported its sign-in yet has no account to name: it stands alone.
      const accountOf = accountKeysOf(providers.map((p) => ({ ...p, auth: p.auth ?? {} })));
      const status = yield* guard.status;
      const reading = (accountKey: string): Reading =>
        (status.accounts.find((a) => a.accountKey === accountKey)?.reading ?? {
          kind: "unreadable",
        }) as Reading;
      const recipe = yield* recipes.byHandle(relay.origin, handle);
      if (recipe) {
        const project = ProjectId.make(recipe.project_id);
        const chosen: ModelSelection | undefined =
          recipe.model_instance && recipe.model
            ? ({ instanceId: recipe.model_instance, model: recipe.model } as ModelSelection)
            : undefined;
        const base = (yield* modelForNewThread(project, chosen).pipe(
          Effect.provideContext(modelContext),
        )).modelSelection;
        const workspace = yield* world.projectWorkspaceId(project);
        const fallbacks =
          status.workspaces.find((w) => w.workspaceId === workspace)?.fallbacks ?? [];
        // The recipe's model when it is on this account's provider, else that account's saved fallback.
        const selectionFor = (accountKey: string): ModelSelection | undefined =>
          accountOf.get(base.instanceId) === accountKey
            ? base
            : fallbacks.find((f) => accountOf.get(f.instanceId) === accountKey);
        const overrides = yield* store.overridesOf(relay.origin, recipe.id);
        const role = overrides.some((o) => o.requester.startsWith("role:"))
          ? yield* world.roleOf(relay, ask.from.owner.id)
          : undefined;
        const keys = requesterKeys(ask, role);
        // A person's override beats an agent's, and an agent's a role's (an agent decision).
        const override = OVERRIDE_PRECEDENCE.map((kind) => keys[kind])
          .map((key) => overrides.find((o) => o.requester === key))
          .find((o) => o !== undefined);
        const entries = override ? override.accounts : yield* store.listFor(relay.origin, recipe.id, "");
        const caps = yield* store.capsFor(
          relay.origin,
          now,
          override && { recipe: recipe.id, requester: override.requester },
        );
        const scopes = caps.map((c) => c.scope);
        if (entries.length === 0) {
          const accountKey = accountOf.get(base.instanceId);
          return {
            kind: "plan" as const,
            scopes,
            plan: planAuto({
              caps,
              mode: "own",
              requireReadable: false,
              accountKey,
              selection: base,
              reading: reading(accountKey ?? ""),
              stopped: (yield* guard.holds(project, base)) !== undefined,
            }),
          };
        }
        const stopped = new Map<string, boolean>();
        for (const entry of entries) {
          const selection = selectionFor(entry.accountKey);
          stopped.set(
            entry.accountKey,
            selection !== undefined && (yield* guard.holds(project, selection)) !== undefined,
          );
        }
        return {
          kind: "plan" as const,
          scopes,
          plan: planAuto({
            caps,
            mode: "list",
            entries,
            lookup: (accountKey) => ({
              reading: reading(accountKey),
              stopped: stopped.get(accountKey) === true,
            }),
            selectionFor,
          }),
        };
      }
      // A subscribed agent: its own model and its own usage guard. Nothing is accepted while its usage cannot
      // be read; the daily cap still applies.
      const thread = yield* world.localThread(relay.origin, handle);
      if (!thread) return { kind: "foreign" as const };
      const accountKey = accountOf.get(thread.modelSelection.instanceId);
      const caps = yield* store.capsFor(relay.origin, now);
      return {
        kind: "plan" as const,
        scopes: caps.map((c) => c.scope),
        plan: planAuto({
          caps,
          mode: "own",
          requireReadable: true,
          accountKey,
          selection: thread.modelSelection,
          reading: reading(accountKey ?? ""),
          stopped: (yield* guard.holds(thread.projectId, thread.modelSelection)) !== undefined,
        }),
      };
    });

    /**
     * Accepts one question by rule, or leaves it waiting with its reason. Counted against its caps only after the
     * relay accepted it, once per ask, so a retry or a second pass never counts it twice. `accept` makes the
     * signed request and answers whether the relay opened the ask.
     */
    const decide = Effect.fn("AutoAccept.decide")(function* (
      relay: RelayEnrolment,
      ask: ChatAsk,
      handle: string,
      accept: Effect.Effect<boolean>,
    ) {
      const outcome = yield* evaluate(relay, ask, handle);
      if (outcome.kind === "foreign") return "foreign" as const;
      if (outcome.plan.kind === "wait") {
        yield* store.setWait(relay.origin, ask.id, outcome.plan.reason);
        return "waits" as const;
      }
      const opened = yield* accept;
      const now = yield* Clock.currentTimeMillis;
      if (!opened) {
        // The relay refused (a rule went, a pause came): nothing is counted, and the ask keeps waiting.
        return "refused" as const;
      }
      const { choice } = outcome.plan;
      if (choice) yield* store.choose(relay.origin, ask.id, choice.selection);
      yield* store.countAccepted(relay.origin, now, ask.id, outcome.scopes);
      yield* store.clearWait(relay.origin, ask.id);
      return "accepted" as const;
    });

    const waitingMarked = Effect.fn("AutoAccept.waitingMarked")(function* (relay: RelayEnrolment) {
        const items: ChatAsk[] = [];
        let cursor: string | null = null;
        do {
          const page: LenientPage<ChatAsks> = yield* relay
            .signedChat(
              "GET",
              "asks?limit=100&role=owner&state=waiting_owner" +
                (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
            )
            .pipe(Effect.flatMap((r) => readAsks(r.body)));
          items.push(...page.page.items);
          cursor = page.page.nextCursor;
        } while (cursor);
        return items.filter((ask) => ask.ruleMatch === true);
    });

    /**
     * One pass over the questions that name an agent of this machine: accept the ones a budget allows. A question
     * that no longer waits drops its reason. A routed question is chosen and accepted where it is routed.
     */
    const pass = Effect.fn("AutoAccept.pass")(function* (relay: RelayEnrolment) {
      const marked = yield* waitingMarked(relay);
      const live = new Set(marked.map((ask) => ask.id));
      for (const stale of yield* store.waits(relay.origin))
        if (!live.has(stale.askId)) yield* store.clearWait(relay.origin, stale.askId);
      for (const ask of marked) {
        if (ask.to.kind !== "agent") continue;
        const handle = ask.to.handle;
        yield* decide(
          relay,
          ask,
          handle,
          relay
            .signedChat("POST", "asks/" + encodeURIComponent(ask.id) + "/decision", { byRule: true })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not decide a question by rule", cause),
          ),
        );
      }
    });

    return { evaluate, decide, pass, store };
});
export type AutoAccept = Effect.Success<ReturnType<typeof makeAutoAccept>>;
export type { AutoBudgetStore };

// Banneret Hub: the recipe RPCs (PRD-ORCH-thread-header R60 to R62, R68, R69). A recipe is saved on this
// machine only; the relay knows its handle (kind `recipe`, a name, this machine) and nothing else. A person
// saves, changes and deletes it from the Hub: an agent session gets `not_person`, and no tool offers it.
import {
  BANNERET_RECIPE_WS_METHODS,
  BanneretRecipeError,
  ProjectId,
  capMemoryBoxes,
  memoryChoices,
  type BanneretRecipeDeleteInput,
  type BanneretRecipeKeptInput,
  type BanneretRecipeRunsInput,
  type BanneretRecipeSaveInput,
  type BanneretRecipesInput,
} from "@t3tools/contracts";
// oxlint-disable effecttsgo/node-builtin-import -- random bytes for a recipe id, made once when it is saved.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { makeThreadRelayResolvers } from "../agents/AgentRelays.ts";
import { Features } from "../Features.ts";
import { loadScopes } from "../OrchestratorScope.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { makeAutoBudgets } from "./AutoBudgets.ts";
import { makeRecipeRunStore, settleKept, settleOk, toRecipeRun } from "./RecipeRuns.ts";
import {
  encodePresets,
  makeRecipes,
  recipeHandleId,
  recipeView as view,
  type RecipeRow,
} from "./Recipes.ts";

/** What the recipe checks need from the rest of the server. */
export interface RecipeAccess {
  /** The relay offers the agent lane and recipes now (its chat flags). */
  readonly modelAvailable?: (
    model: NonNullable<BanneretRecipeSaveInput["model"]>,
  ) => Effect.Effect<boolean>;
  readonly reportAvailable?: (
    origin: string,
    target: NonNullable<NonNullable<BanneretRecipeSaveInput["context"]>["reportTo"]>,
  ) => Effect.Effect<boolean>;
  readonly allowedBoxes?: (
    origin: string,
  ) => Effect.Effect<NonNullable<BanneretRecipeSaveInput["context"]>["memoryBoxes"]>;
  readonly offered: (relayOrigin: string) => Effect.Effect<boolean>;
  /** The project belongs to this relay's company on this machine. */
  readonly projectInWorkspace: (relayOrigin: string, projectId: string) => Effect.Effect<boolean>;
}

export const makeRecipeAccess = Effect.gen(function* () {
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const resolvers = Option.isSome(identity)
    ? Option.some(
        yield* makeThreadRelayResolvers.pipe(
          Effect.provideService(ServerEnvironmentIdentity, identity.value),
        ),
      )
    : Option.none();
  const feed = yield* BanneretRelayFeed;
  const registry = yield* ProviderRegistry;
  const features = yield* Features;
  const reportContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof loadScopes> | typeof readDesignations>
    >();
  return {
    offered: feed.recipes,
    allowedBoxes: Effect.fn("BanneretRecipes.allowedBoxes")(
      function* (origin: string) {
        const scope = (yield* loadScopes()).find((scope) => scope.relayOrigin === origin);
        const policy = scope ? yield* features.memoryPolicy(origin, scope.key) : null;
        return memoryChoices({
          company: policy === null ? null : policy?.ordinary,
          hasProject: true,
        });
      },
      Effect.provideContext(reportContext),
      Effect.orElseSucceed(() => ["chat"] as const),
    ),
    reportAvailable: Effect.fn("BanneretRecipes.reportAvailable")(
      function* (
        origin: string,
        target: Parameters<NonNullable<RecipeAccess["reportAvailable"]>>[1],
      ) {
        const scope = (yield* loadScopes()).find((scope) => scope.relayOrigin === origin);
        if (!scope) return false;
        const designation = (yield* readDesignations)[scope.key];
        return Boolean(
          target.kind === "main" ? designation?.main : designation?.projects[target.projectId],
        );
      },
      Effect.provideContext(reportContext),
      Effect.orElseSucceed(() => false),
    ),
    modelAvailable: (pick: NonNullable<BanneretRecipeSaveInput["model"]>) =>
      registry.getProviders.pipe(
        Effect.map((providers) =>
          providers.some(
            (provider) =>
              provider.instanceId === pick.instanceId &&
              provider.enabled &&
              provider.installed &&
              provider.models.some((model) => model.slug === pick.model),
          ),
        ),
      ),
    projectInWorkspace: Effect.fn("BanneretRecipes.projectInWorkspace")(
      function* (relayOrigin: string, projectId: string) {
        if (Option.isNone(resolvers)) return false;
        return (yield* resolvers.value.projectRelay(ProjectId.make(projectId))) === relayOrigin;
      },
      Effect.orElseSucceed(() => false),
    ),
  } satisfies RecipeAccess;
});

const fail = (code: BanneretRecipeError["code"], message: string) =>
  new BanneretRecipeError({ code, message });

/** Only a person reads, saves, changes or deletes a recipe, or decides on a kept result. */
export const recipeRpcHandlers = Effect.fn("BanneretRecipes.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
  access: RecipeAccess,
) {
  const recipes = yield* makeRecipes;
  const runs = yield* makeRecipeRunStore;
  const budgets = yield* makeAutoBudgets;
  const enrolment = yield* BanneretEnrolment;
  const person = Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(fail("not_person", "Only a person can manage recipes, from the Hub.")),
  );
  const offered = (origin: string) =>
    Effect.flatMap(access.offered(origin), (on) =>
      on ? Effect.void : Effect.fail(fail("recipes_unavailable", "This relay offers no recipes.")),
    );
  const relayFor = Effect.fn("BanneretRecipes.relay")(function* (origin: string) {
    const relay = yield* enrolment.relay(origin);
    return relay ?? (yield* fail("not_enrolled", "This machine is not enrolled with that relay."));
  });
  return {
    [BANNERET_RECIPE_WS_METHODS.list]: Effect.fn("BanneretRecipes.list")(function* (
      input: BanneretRecipesInput,
    ) {
      yield* person;
      return (yield* recipes.list(input.relayOrigin)).map(view);
    }),
    [BANNERET_RECIPE_WS_METHODS.save]: Effect.fn("BanneretRecipes.save")(function* (
      input: BanneretRecipeSaveInput,
    ) {
      yield* person;
      yield* offered(input.relayOrigin);
      const relay = yield* relayFor(input.relayOrigin);
      const existing =
        input.id === undefined ? undefined : yield* recipes.get(input.relayOrigin, input.id);
      if (input.id !== undefined && !existing)
        return yield* fail("not_found", "That recipe is gone.");
      if (!(yield* access.projectInWorkspace(input.relayOrigin, input.projectId)))
        return yield* fail("invalid", "Choose a project of this workspace on this machine.");
      if (
        input.model &&
        access.modelAvailable &&
        !(
          input.model.instanceId === existing?.model_instance &&
          input.model.model === existing?.model
        ) &&
        !(yield* access.modelAvailable(input.model))
      ) {
        return yield* fail("invalid", "Choose a model available on this machine.");
      }
      if (
        input.context?.reportTo &&
        access.reportAvailable &&
        !(yield* access.reportAvailable(input.relayOrigin, input.context.reportTo))
      ) {
        return yield* fail("invalid", "Choose an orchestrator of this workspace on this machine.");
      }
      if (
        input.output.posting === "orchestrator" &&
        (!input.context?.approvalTo ||
          !(yield* (
            access.reportAvailable?.(input.relayOrigin, input.context.approvalTo) ??
            Effect.succeed(false)
          )))
      ) {
        return yield* fail("invalid", "Choose an orchestrator of this workspace for approval.");
      }
      const scanner = yield* relay.secretScanner.pipe(
        Effect.mapError(() => fail("secret", "The secret check is unavailable. Try again.")),
      );
      if (
        scanner.has({ text: input.instructions }) ||
        scanner.has({ text: input.output.checkText }) ||
        scanner.has({ text: input.name }) ||
        (input.context?.files.some((file) => scanner.has({ text: file })) ?? false)
      )
        return yield* fail(
          "secret",
          "This recipe looks like it contains a secret. It was not saved.",
        );
      const id = existing?.id ?? "r_" + NodeCrypto.randomBytes(12).toString("hex");
      const handle = recipeHandleId(id);
      const status = yield* relay.status;
      if (!status.machineId) return yield* fail("not_enrolled", "This machine is not enrolled.");
      // The handle first: a name the relay refuses means nothing is saved here.
      yield* relay
        .signedChat("PUT", "handles/" + handle, {
          kind: "recipe",
          name: input.name,
          provider: "recipe",
          machineId: status.machineId,
        })
        .pipe(
          Effect.mapError((e) =>
            e.code === "malformed" && /taken/i.test(e.message)
              ? fail("name_taken", "That recipe name is taken. Choose another.")
              : fail("relay_failed", e.message),
          ),
        );
      const row: RecipeRow = {
        origin: input.relayOrigin,
        id,
        handle_id: handle,
        name: input.name,
        project_id: input.projectId,
        model_instance: input.model?.instanceId ?? null,
        model: input.model?.model ?? null,
        instructions: input.instructions,
        max_concurrent: input.maxConcurrent,
        start_window_minutes: input.startWindowMinutes,
        max_per_hour: input.maxPerHour,
        ok_before_run: input.okBeforeRun ? 1 : 0,
        posting: input.output.posting,
        check_presets: encodePresets(input.output.checkPresets),
        check_text: input.output.checkText,
      };
      const context =
        input.context && access.allowedBoxes
          ? {
              ...input.context,
              memoryBoxes: capMemoryBoxes(
                input.context.memoryBoxes,
                yield* access.allowedBoxes(input.relayOrigin),
              ).boxes,
            }
          : input.context;
      yield* recipes.put(row, context);
      return view((yield* recipes.get(input.relayOrigin, id)) ?? row);
    }),
    // Deleting removes its subscriptions and retires its handle; runs in progress finish.
    [BANNERET_RECIPE_WS_METHODS.remove]: Effect.fn("BanneretRecipes.remove")(function* (
      input: BanneretRecipeDeleteInput,
    ) {
      yield* person;
      const recipe = yield* recipes.get(input.relayOrigin, input.id);
      if (!recipe) return;
      const relay = yield* relayFor(input.relayOrigin);
      yield* relay.signedChat("DELETE", "handles/" + recipe.handle_id).pipe(
        Effect.catchIf(
          (e) => e.status === 404,
          () => Effect.void,
        ),
        Effect.mapError((e) => fail("relay_failed", e.message)),
      );
      yield* recipes.remove(input.relayOrigin, input.id);
      yield* budgets.clearRecipe(input.relayOrigin, input.id);
    }),
    [BANNERET_RECIPE_WS_METHODS.runs]: Effect.fn("BanneretRecipes.runs")(function* (
      input: BanneretRecipeRunsInput,
    ) {
      yield* person;
      if (input.card !== undefined) {
        const run = yield* runs.forCard(input.relayOrigin, input.card);
        if (!run || !(yield* access.projectInWorkspace(input.relayOrigin, run.project))) return [];
        return [toRecipeRun(run)];
      }
      const rows = yield* input.pendingOnly
        ? runs.pending(input.relayOrigin)
        : runs.list(input.relayOrigin, input.recipeId);
      return (yield* Effect.filter(rows, (run) =>
        access.projectInWorkspace(input.relayOrigin, run.project),
      )).map(toRecipeRun);
    }),
    [BANNERET_RECIPE_WS_METHODS.decide]: Effect.fn("BanneretRecipes.decide")(function* (
      input: BanneretRecipeKeptInput,
    ) {
      yield* person;
      const editedText = input.editedText?.trim();
      if (editedText !== undefined && (input.decision !== "post" || !editedText)) {
        return yield* fail("invalid", "Enter a draft to post.");
      }
      const relay = yield* relayFor(input.relayOrigin);
      if (editedText !== undefined) {
        const scanner = yield* relay.secretScanner.pipe(
          Effect.mapError(() => fail("secret", "The secret check is unavailable. Try again.")),
        );
        if (scanner.has({ text: editedText })) {
          return yield* fail("secret", "This draft looks like it contains a secret.");
        }
      }
      const answer =
        input.decision === "run" || input.decision === "skip"
          ? settleOk(runs, relay, input.deliveryId, input.decision)
          : settleKept(runs, relay, input.deliveryId, input.decision, editedText);
      const done = yield* answer.pipe(Effect.mapError((e) => fail("relay_failed", e.message)));
      if (!done) return yield* fail("not_found", "That is no longer waiting for you.");
    }),
  };
});

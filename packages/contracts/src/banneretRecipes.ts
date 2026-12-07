// Banneret Hub: recipes for the agent lane (PRD-ORCH-thread-header, part J). A recipe is an agent that
// starts a new chat when it is invoked from a channel's agent lane. Its project, model, instructions and
// output rules live on the owner's machine and never reach the relay, which knows only its handle.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId } from "./baseSchemas.ts";
import { RecipeBudget } from "./banneretAutoBudgets.ts";
import { MemoryBoxes } from "./banneretThreadSettings.ts";

export const BANNERET_RECIPE_WS_METHODS = {
  list: "server.banneretRecipes",
  save: "server.banneretRecipeSave",
  remove: "server.banneretRecipeDelete",
  runs: "server.banneretRecipeRuns",
  decide: "server.banneretRecipeKept",
  startSetup: "server.banneretRecipeStartSetup",
  readSetup: "server.banneretRecipeReadSetup",
} as const;

export const RECIPE_INSTRUCTIONS_MAX = 4000;
export const RECIPE_CHECK_TEXT_MAX = 400;
/** A run that waits for a free slot or a reachable machine starts within this, else it is refused. */
export const RECIPE_START_WINDOW_MINUTES = 15;
export const RECIPE_MAX_CONCURRENT = 4;
/** Most runs one recipe may start in a rolling hour. */
export const RECIPE_MAX_PER_HOUR = 60;
export const RECIPE_DEFAULT_PER_HOUR = 6;

/** What a person can ask a run to check before it posts: the run judges them. */
export const RECIPE_CHECK_PRESETS = [
  "changes_code",
  "touches_area",
  "cannot_finish",
  "mentions_customer",
] as const;

export const RecipeName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/));

/** Output rules, all optional. */
export const RecipeOutputRules = Schema.Struct({
  /** `now` posts the result as soon as the run ends; `keep` keeps every result for the owner's approval. */
  posting: Schema.Literals(["now", "keep", "orchestrator"]),
  /** Conditions for the run to keep its output back and ask the owner, besides the free text. */
  checkPresets: Schema.Array(Schema.Literals(RECIPE_CHECK_PRESETS)).check(Schema.isUnique()),
  checkText: Schema.String.check(Schema.isMaxLength(RECIPE_CHECK_TEXT_MAX)),
});
export type RecipeOutputRules = typeof RecipeOutputRules.Type;

const RecipeReportTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("main") }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: Schema.String }),
]);
export const RecipeContext = Schema.Struct({
  memoryBoxes: MemoryBoxes.check(Schema.isUnique()),
  skills: Schema.Array(Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))).check(
    Schema.isUnique(),
    Schema.isMaxLength(8),
  ),
  files: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300))).check(
    Schema.isUnique(),
    Schema.isMaxLength(8),
  ),
  reportTo: Schema.optionalKey(RecipeReportTarget),
  approvalTo: Schema.optionalKey(RecipeReportTarget),
});
export type RecipeContext = typeof RecipeContext.Type;

const RecipeFields = {
  name: RecipeName,
  projectId: Schema.String,
  /** The model the run uses; the project's pick on this machine when absent. */
  model: Schema.optionalKey(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  context: Schema.optionalKey(RecipeContext),
  instructions: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RECIPE_INSTRUCTIONS_MAX),
  ),
  maxConcurrent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: RECIPE_MAX_CONCURRENT })),
  startWindowMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  /** Runs started in a rolling hour, counted on this machine; the next waits inside its start window. */
  maxPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: RECIPE_MAX_PER_HOUR })),
  /** On by default: each run waits for the owner's Run in Needs you. Turning it off is a person's choice. */
  okBeforeRun: Schema.Boolean,
  output: RecipeOutputRules,
};

export const BanneretRecipe = Schema.Struct({
  id: Schema.String,
  /** The recipe's handle on the relay: what is subscribed to a lane and mentioned. */
  handleId: Schema.String,
  ...RecipeFields,
});
export type BanneretRecipe = typeof BanneretRecipe.Type;

export const BanneretRecipesInput = Schema.Struct({ relayOrigin: Schema.String });
export type BanneretRecipesInput = typeof BanneretRecipesInput.Type;

/** A new recipe has no `id`. Saving changes future runs only. */
export const BanneretRecipeSaveInput = Schema.Struct({
  relayOrigin: Schema.String,
  id: Schema.optionalKey(Schema.String),
  ...RecipeFields,
});
export type BanneretRecipeSaveInput = typeof BanneretRecipeSaveInput.Type;

export const BanneretRecipeDeleteInput = Schema.Struct({
  relayOrigin: Schema.String,
  id: Schema.String,
});
export type BanneretRecipeDeleteInput = typeof BanneretRecipeDeleteInput.Type;

/**
 * queued (or awaiting_ok, until its owner says Run or Skip) -> running -> posting -> posted; running ->
 * kept -> posting | discarded; running -> stopping -> failed; queued -> failed | expired | skipped.
 */
const RECIPE_RUN_STATES = [
  "queued",
  "awaiting_ok",
  "running",
  "stopping",
  "drafting",
  "posting",
  "posting_approved",
  "discarding",
  "kept",
  "reviewing",
  "posted",
  "discarded",
  "failed",
  "expired",
  "skipped",
] as const;

export const BanneretRecipeRun = Schema.Struct({
  deliveryId: Schema.String,
  recipeId: Schema.String,
  recipeName: Schema.String,
  state: Schema.Literals(RECIPE_RUN_STATES),
  /** Who invoked the recipe and what they wrote, to the owner only: the review item quotes it. */
  invocation: Schema.optionalKey(Schema.Struct({ from: Schema.String, text: Schema.String })),
  conversationId: Schema.String,
  /** The run's chat, which only the owner opens. */
  threadId: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  /** Why a run failed, expired or was kept. */
  reason: Schema.optionalKey(Schema.String),
  /** A kept result, waiting for the owner. */
  draft: Schema.optionalKey(Schema.String),
});
export type BanneretRecipeRun = typeof BanneretRecipeRun.Type;

const RecipeRunCard = Schema.Struct({
  conversationId: Schema.String,
  match: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("run"), handleId: Schema.String, label: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("ask"), askId: Schema.String }),
  ]),
});
export type RecipeRunCard = typeof RecipeRunCard.Type;

/** A relay card field containing the original message id of an expired recipe ask. */
export const RECIPE_ORIGINAL_ASK_FIELD = "Original ask";

export const RECIPE_DRAFT_MAX = 4000;

export const BanneretRecipeRunsInput = Schema.Struct({
  relayOrigin: Schema.String,
  recipeId: Schema.optionalKey(Schema.String),
  card: Schema.optionalKey(RecipeRunCard),
  pendingOnly: Schema.optionalKey(Schema.Literal(true)),
});
export type BanneretRecipeRunsInput = typeof BanneretRecipeRunsInput.Type;

export const BanneretRecipeKeptInput = Schema.Struct({
  relayOrigin: Schema.String,
  deliveryId: Schema.String,
  /** `post` or `discard` a kept result; `run` or `skip` a run that waits for the owner's OK. */
  decision: Schema.Literals(["post", "discard", "run", "skip"]),
  /** An owner may replace the draft as part of posting it. */
  editedText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(RECIPE_DRAFT_MAX))),
});
export type BanneretRecipeKeptInput = typeof BanneretRecipeKeptInput.Type;

export class BanneretRecipeError extends Schema.TaggedError<BanneretRecipeError>()(
  "BanneretRecipeError",
  {
    code: Schema.Literals([
      "not_person",
      "not_enrolled",
      "recipes_unavailable",
      "secret",
      "not_found",
      "invalid",
      "name_taken",
      "relay_failed",
    ]),
    message: Schema.String,
  },
) {}

const { projectId: _setupProject, ...RecipeSetupFields } = RecipeFields;
export const RecipeSetupProposal = Schema.Struct({
  ...RecipeSetupFields,
  description: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  accounts: Schema.optionalKey(RecipeBudget.fields.accounts),
  overrides: Schema.optionalKey(RecipeBudget.fields.overrides),
});
export type RecipeSetupProposal = typeof RecipeSetupProposal.Type;

/** Form input can be incomplete until the person reviews and saves it. */
export const RecipeSetupForm = Schema.Struct({
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
  instructions: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(RECIPE_INSTRUCTIONS_MAX)),
  ),
  model: RecipeSetupProposal.fields.model,
  context: RecipeSetupProposal.fields.context,
  maxConcurrent: Schema.optionalKey(RecipeSetupProposal.fields.maxConcurrent),
  startWindowMinutes: Schema.optionalKey(RecipeSetupProposal.fields.startWindowMinutes),
  maxPerHour: Schema.optionalKey(RecipeSetupProposal.fields.maxPerHour),
  okBeforeRun: Schema.optionalKey(RecipeSetupProposal.fields.okBeforeRun),
  output: Schema.optionalKey(RecipeSetupProposal.fields.output),
  accounts: RecipeSetupProposal.fields.accounts,
  overrides: RecipeSetupProposal.fields.overrides,
});
export type RecipeSetupForm = typeof RecipeSetupForm.Type;

export const RecipeSetupStart = Schema.Struct({
  threadId: ThreadId,
  relayOrigin: Schema.String,
  conversationId: Schema.String,
  projectId: Schema.String,
  form: Schema.optionalKey(RecipeSetupForm),
});
export const RecipeSetupRead = Schema.Struct({
  threadId: ThreadId,
  relayOrigin: Schema.String,
  conversationId: Schema.String,
  projectId: Schema.String,
  form: RecipeSetupForm,
  proposed: Schema.Boolean,
});

const error = Schema.Union([BanneretRecipeError, EnvironmentAuthorizationError]);

export const banneretRecipeRpcs = [
  Rpc.make(BANNERET_RECIPE_WS_METHODS.list, {
    payload: BanneretRecipesInput,
    success: Schema.Array(BanneretRecipe),
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.save, {
    payload: BanneretRecipeSaveInput,
    success: BanneretRecipe,
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.remove, {
    payload: BanneretRecipeDeleteInput,
    success: Schema.Void,
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.runs, {
    payload: BanneretRecipeRunsInput,
    success: Schema.Array(BanneretRecipeRun),
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.decide, {
    payload: BanneretRecipeKeptInput,
    success: Schema.Void,
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.startSetup, {
    payload: RecipeSetupStart,
    success: Schema.Void,
    error,
  }),
  Rpc.make(BANNERET_RECIPE_WS_METHODS.readSetup, {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(RecipeSetupRead),
    error,
  }),
] as const;

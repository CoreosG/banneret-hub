// Banneret Hub: recipes (PRD-ORCH-thread-header R60 to R62, R68, R69). A recipe is saved on this machine
// only; the relay knows its handle (kind `recipe`, a name, this machine) and nothing else. A person saves,
// changes and deletes it from the Hub: an agent session gets `not_person`, and no tool offers it.
import { RECIPE_CHECK_PRESETS, type BanneretRecipe } from "@t3tools/contracts";
// @effect-diagnostics nodeBuiltinImport:off - a stable synchronous hash for a handle made from a recipe id.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export interface RecipeRow {
  readonly origin: string;
  readonly id: string;
  readonly handle_id: string;
  readonly name: string;
  readonly project_id: string;
  readonly model_instance: string | null;
  readonly model: string | null;
  readonly instructions: string;
  readonly max_concurrent: number;
  readonly start_window_minutes: number;
  readonly max_per_hour: number;
  readonly ok_before_run: number;
  readonly posting: string;
  readonly check_presets: string;
  readonly check_text: string;
}

export const encodePresets = (presets: readonly string[]) => JSON.stringify(presets);

/** The relay's id for a recipe's handle: made from the recipe, so it never changes with its name. */
export const recipeHandleId = (id: string) =>
  "h_" +
  NodeCrypto.createHash("sha256")
    .update("recipe:" + id)
    .digest("hex")
    .slice(0, 40);

const PRESET_TEXT: Record<(typeof RECIPE_CHECK_PRESETS)[number], string> = {
  changes_code: "it changes code",
  touches_area: "it touches an area the owner did not name",
  cannot_finish: "you cannot finish it",
  mentions_customer: "it mentions a customer",
};

/** The conditions a run judges, in words: the presets and the owner's own text. */
export const recipeChecks = (recipe: Pick<RecipeRow, "check_presets" | "check_text">) => {
  const presets = (JSON.parse(recipe.check_presets) as string[]).flatMap((p) => {
    const text = PRESET_TEXT[p as keyof typeof PRESET_TEXT];
    return text ? [text] : [];
  });
  return [...presets, ...(recipe.check_text.trim() ? [recipe.check_text.trim()] : [])].join("; ");
};

export const recipeView = (row: RecipeRow): BanneretRecipe => ({
  id: row.id,
  handleId: row.handle_id,
  name: row.name,
  projectId: row.project_id,
  ...(row.model_instance &&
    row.model && { model: { instanceId: row.model_instance, model: row.model } }),
  instructions: row.instructions,
  maxConcurrent: row.max_concurrent,
  startWindowMinutes: row.start_window_minutes,
  maxPerHour: row.max_per_hour,
  okBeforeRun: row.ok_before_run === 1,
  output: {
    posting: row.posting === "keep" ? "keep" : "now",
    checkPresets: JSON.parse(row.check_presets),
    checkText: row.check_text,
  },
});

export const makeRecipes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipes (
    origin TEXT NOT NULL, id TEXT NOT NULL, handle_id TEXT NOT NULL, name TEXT NOT NULL,
    project_id TEXT NOT NULL, model_instance TEXT, model TEXT, instructions TEXT NOT NULL,
    max_concurrent INTEGER NOT NULL, start_window_minutes INTEGER NOT NULL,
    max_per_hour INTEGER NOT NULL, ok_before_run INTEGER NOT NULL, posting TEXT NOT NULL,
    check_presets TEXT NOT NULL, check_text TEXT NOT NULL,
    PRIMARY KEY (origin, id)
  )`.pipe(Effect.orDie);
  return {
    list: (origin: string) =>
      sql<RecipeRow>`SELECT * FROM banneret_recipes WHERE origin = ${origin} ORDER BY name`.pipe(
        Effect.orDie,
      ),
    get: (origin: string, id: string) =>
      sql<RecipeRow>`SELECT * FROM banneret_recipes WHERE origin = ${origin} AND id = ${id}`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]),
      ),
    byHandle: (origin: string, handle: string) =>
      sql<RecipeRow>`SELECT * FROM banneret_recipes WHERE origin = ${origin} AND handle_id = ${handle}`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]),
      ),
    put: (row: RecipeRow) =>
      sql`INSERT OR REPLACE INTO banneret_recipes
        (origin, id, handle_id, name, project_id, model_instance, model, instructions, max_concurrent,
         start_window_minutes, max_per_hour, ok_before_run, posting, check_presets, check_text)
        VALUES (${row.origin}, ${row.id}, ${row.handle_id}, ${row.name}, ${row.project_id},
          ${row.model_instance}, ${row.model}, ${row.instructions}, ${row.max_concurrent},
          ${row.start_window_minutes}, ${row.max_per_hour}, ${row.ok_before_run}, ${row.posting},
          ${row.check_presets}, ${row.check_text})`.pipe(Effect.orDie, Effect.asVoid),
    remove: (origin: string, id: string) =>
      sql`DELETE FROM banneret_recipes WHERE origin = ${origin} AND id = ${id}`.pipe(
        Effect.orDie,
        Effect.asVoid,
      ),
  };
});

import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId } from "./baseSchemas.ts";

// One instructions file for every agent, on a machine whose person turned it on
// (docs/hub/map/skills-and-instructions.md#one-instructions-file). The same merge works on one
// project's own files, but the Hub never writes one git tracks.

/**
 * `source` is the shared AGENTS.md, `pointer` a provider's file that imports it, `rules` that
 * provider's own rules file, and `copy` a file holding a copy of it for a provider that cannot import.
 */
const Kind = Schema.Literals(["source", "pointer", "rules", "copy"]);

export const InstructionsChange = Schema.Struct({
  path: Schema.String,
  kind: Kind,
  /** The file's name as the screen says it. */
  label: Schema.String,
  /** The provider it belongs to; null for the shared file. */
  agent: Schema.NullOr(Schema.String),
  /** Null for a file that does not exist yet. */
  before: Schema.NullOr(Schema.String),
  after: Schema.String,
});
export type InstructionsChange = typeof InstructionsChange.Type;

export const InstructionsPreviewView = Schema.Struct({
  /** Apply names this, so a file that changed in between is not written. */
  id: Schema.String,
  files: Schema.Array(InstructionsChange),
  /** The changed files of a project that git tracks. With any, the Hub writes none of the merge. */
  tracked: Schema.Array(Schema.String),
  /** The providers whose own files were merged. */
  merged: Schema.Array(Schema.String),
  /** What those files hold: lines for every agent, lines for one only, and lines said twice. */
  shared: Schema.Array(Schema.String),
  only: Schema.Array(Schema.Struct({ agent: Schema.String, lines: Schema.Array(Schema.String) })),
  twice: Schema.Array(Schema.String),
  /** Files that are left alone, and why. */
  skipped: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      reason: Schema.Literals(["protected", "unsafe", "no_file", "unknown"]),
    }),
  ),
});
export type InstructionsPreviewView = typeof InstructionsPreviewView.Type;

export const InstructionsDrift = Schema.Struct({
  path: Schema.String,
  label: Schema.String,
  agent: Schema.NullOr(Schema.String),
  /**
   * `edited`: someone wrote in it. `missing`: it was deleted. `behind`: its copy is older than the
   * shared file. `hidden`: another file is read instead. `protected`: it can no longer be written.
   * `source_missing`: the shared file is gone or empty.
   */
  state: Schema.Literals(["edited", "missing", "behind", "hidden", "protected", "source_missing"]),
  /** For `edited`: the lines that were added. */
  added: Schema.String,
  /** The file holds a copy of the shared file instead of pointing to it. */
  copy: Schema.optionalKey(Schema.Boolean),
});
export type InstructionsDrift = typeof InstructionsDrift.Type;

export const InstructionsView = Schema.Struct({
  supported: Schema.Boolean,
  state: Schema.Literals(["off", "applied", "undone"]),
  /** The machine is marked so the Hub writes no provider file on it. */
  referenceOnly: Schema.Boolean,
  /** The providers whose files follow the shared file. */
  agents: Schema.Array(Schema.String),
  drift: Schema.Array(InstructionsDrift),
  backups: Schema.Array(
    Schema.Struct({ path: Schema.String, label: Schema.String, savedAt: Schema.String }),
  ),
  canUndo: Schema.Boolean,
  /** The person asked the Hub to update copies by itself when the shared file changes. */
  keepInStep: Schema.Boolean,
  /** After an undo: files left as they were because they had been edited since. */
  left: Schema.Array(Schema.String),
  /** Only in the answer to `preview`. */
  preview: Schema.optionalKey(InstructionsPreviewView),
  /** Only in the answer to `backup`: the original's text. */
  original: Schema.optionalKey(Schema.String),
});
export type InstructionsView = typeof InstructionsView.Type;

/** A project's own instruction files, in its folder, instead of the person's. */
const projectId = Schema.optionalKey(ProjectId);

export const InstructionsInput = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["status", "preview", "undo"]), projectId }),
  Schema.Struct({ kind: Schema.Literal("apply"), previewId: Schema.String, projectId }),
  /** What to do with lines someone added to a file that should follow the shared one. */
  Schema.Struct({
    kind: Schema.Literal("resolve"),
    path: Schema.String,
    choice: Schema.Literals(["move", "keep", "discard"]),
    projectId,
  }),
  Schema.Struct({ kind: Schema.Literal("backup"), path: Schema.String, projectId }),
  /** Personal files only: the Hub never writes in a project by itself. */
  Schema.Struct({ kind: Schema.Literal("keepInStep"), on: Schema.Boolean }),
]);
export type InstructionsInput = typeof InstructionsInput.Type;

export class InstructionsError extends Schema.TaggedError<InstructionsError>()(
  "InstructionsError",
  {
    /**
     * `empty`: there are no instructions anywhere to put in the shared file. `tracked`: it would
     * write a file git tracks.
     */
    reason: Schema.Literals(["stale", "refused", "empty", "tracked", "failed"]),
    /** The file that could not be written or read. */
    file: Schema.optionalKey(Schema.String),
  },
) {}

export const instructionsMethod = "server.banneretInstructions";
export const instructionsRpc = Rpc.make(instructionsMethod, {
  payload: InstructionsInput,
  success: InstructionsView,
  error: Schema.Union([EnvironmentAuthorizationError, InstructionsError]),
});

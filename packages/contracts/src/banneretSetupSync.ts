import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId } from "./baseSchemas.ts";

export const setupSyncThreadPrefix = "setup-sync-";
export const setupSyncMethod = "server.banneretSetupSync";
export const setupSyncProviders = ["claudeCode", "codex", "cursor"] as const;
const Provider = Schema.Literals(setupSyncProviders);
export type SetupSyncProvider = typeof Provider.Type;
/** A synced provider, or one a local setup adapter adds, which only receives translations. */
const Target = Schema.String.check(Schema.isPattern(/^[\w-]{1,64}$/));
const Refusal = Schema.Literals([
  "unsafe",
  "unsupported",
  "protected",
  "unreadable",
  "unguarded",
  "changed",
  "secret",
  "format",
  "mixedLineEndings",
  "ownership",
]);
const Version = Schema.Struct({
  path: Schema.String,
  text: Schema.NullOr(Schema.String),
});
const Change = Schema.Struct({
  id: Schema.String,
  provider: Target,
  before: Version,
  after: Version,
  approval: Schema.Literals(["automatic", "confirm", "hook"]),
});
const Conflict = Schema.Struct({
  id: Schema.String,
  versions: Schema.Struct({
    claudeCode: Schema.Array(Version),
    codex: Schema.Array(Version),
    cursor: Schema.optional(Schema.Array(Version)),
  }),
});
const Skip = Schema.Struct({
  id: Schema.String,
  provider: Target,
  reason: Refusal,
  source: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  server: Schema.optional(Schema.String),
});
const InstructionNotice = Schema.Struct({
  // Instructions are also compared for providers sync does not copy between.
  provider: Schema.Literals([...setupSyncProviders, "opencode", "antigravity"]),
  source: Version,
  canonical: Version,
});
const Preview = Schema.Struct({
  token: Schema.String,
  kind: Schema.Literals([
    "first",
    "automatic",
    "confirm",
    "resolution",
    "undo",
    "proposal",
    "setting",
  ]),
  deadline: Schema.NullOr(Schema.Number),
  changes: Schema.Array(Change),
});
export const SetupSyncView = Schema.Struct({
  enabled: Schema.Boolean,
  supported: Schema.Boolean,
  instructions: Schema.Array(InstructionNotice),
  batchMinutes: Schema.Number,
  status: Schema.Literals(["pending", "syncing", "synced", "attention"]),
  deadline: Schema.NullOr(Schema.Number),
  preview: Schema.NullOr(Preview),
  conflicts: Schema.Array(Conflict),
  hooks: Schema.Array(Change),
  skips: Schema.Array(Skip),
  outcomes: Schema.Array(Change),
  canUndo: Schema.Boolean,
  /**
   * The setting that makes an agent read AGENTS.md, in the agent's own settings file: `off` can be
   * saved, `saved` was saved from here and can be removed, `own` is already decided by the person's
   * own settings. Only for the person's own setup.
   */
  agentsSetting: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["off", "saved", "own"]),
      providers: Schema.Array(Provider),
    }),
  ),
  /** Setup sync never writes on this machine, in any scope. Absent means it may. */
  referenceOnly: Schema.optional(Schema.Boolean),
});
export type SetupSyncView = typeof SetupSyncView.Type;
const Action = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    includeInstructions: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literals(["preview", "disable", "syncNow", "undo"]) }),
  /** Previews saving that setting (`on`) or removing it. Nothing is written until `apply`. */
  Schema.Struct({ kind: Schema.Literal("agentsSetting"), on: Schema.Boolean }),
  /** Marks or unmarks the whole machine, whatever project the request names. */
  Schema.Struct({ kind: Schema.Literal("referenceOnly"), referenceOnly: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literals(["apply", "cancel"]), token: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("batch"),
    minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 })),
  }),
  Schema.Struct({
    kind: Schema.Literal("resolve"),
    id: Schema.String,
    choice: Schema.Union([Provider, Schema.Literal("separate")]),
  }),
  Schema.Struct({
    kind: Schema.Literal("proposal"),
    id: Schema.String,
    provider: Target,
    proposal: Schema.String.check(Schema.isMaxLength(64 * 1024)),
  }),
  Schema.Struct({
    kind: Schema.Literal("localAdapter"),
    id: Schema.String,
    provider: Target,
  }),
  Schema.Struct({
    kind: Schema.Literal("approveHook"),
    token: Schema.String,
    id: Schema.String,
    provider: Schema.optional(Target),
  }),
]);

const SetupSyncInput = Schema.Struct({ projectId: Schema.NullOr(ProjectId), action: Action });
export type SetupSyncInput = typeof SetupSyncInput.Type;

class SetupSyncError extends Schema.TaggedError<SetupSyncError>()("SetupSyncError", {
  reason: Schema.Literals(["unavailable", "stale", "failed"]),
}) {}

export { SetupSyncError };
export const setupSyncRpc = Rpc.make(setupSyncMethod, {
  payload: SetupSyncInput,
  success: SetupSyncView,
  error: Schema.Union([EnvironmentAuthorizationError, SetupSyncError]),
});

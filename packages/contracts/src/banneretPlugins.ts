import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import {
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
  AuthEnvironmentMaintainScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { TaskLeaseError } from "./taskLeases.ts";

import { ThreadId, ProjectId } from "./baseSchemas.ts";
import { NeedsLocator } from "./banneretNeedsLocator.ts";
export const ToolLevel = Schema.Literals(["none", "read", "read_write"]);
export type ToolLevel = typeof ToolLevel.Type;
const thread = { threadId: ThreadId };
const levels = {
  success: Schema.Array(Schema.Struct({ source: Schema.String, level: ToolLevel })),
  error: Schema.Union([EnvironmentAuthorizationError, TaskLeaseError]),
};

export const DefaultWorkspaceTarget = Schema.Struct({ kind: Schema.Literal("default") });
const pluginTarget = Schema.Union([Schema.NonEmptyString, DefaultWorkspaceTarget]);
export type PluginTarget = typeof pluginTarget.Type;
const workspace = { workspaceId: pluginTarget };
const summary = Schema.Struct({
  source: Schema.String,
  description: Schema.String,
  capabilities: Schema.Array(Schema.String),
  auth: Schema.String,
  endpoint: Schema.String,
  contractVersion: Schema.optionalKey(Schema.Number),
  /** The contract version is deprecated, or this Hub no longer accepts it and threads do not get it. */
  warning: Schema.optionalKey(Schema.String),
  /** Which of the two `warning` is about. A `refused` plugin is listed so it can be removed. */
  versionStatus: Schema.optionalKey(Schema.Literals(["retiring", "refused"])),
  /** For `retiring`: the last day the version is accepted, as YYYY-MM-DD. */
  worksUntil: Schema.optionalKey(Schema.String),
  /** A task provider's own word that simultaneous claims of one task have a single winner. */
  atomicClaim: Schema.optionalKey(Schema.Boolean),
});
const preview = Schema.Struct({
  ...summary.fields,
  reviewId: Schema.String,
  manifestUrl: Schema.String,
});
export type SoloPluginPreview = typeof preview.Type;
const result = {
  success: Schema.Array(summary),
  error: Schema.Union([EnvironmentAuthorizationError, TaskLeaseError]),
};
export const CallApproval = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  threadTitle: Schema.String,
  turn: Schema.String,
  sensitive: Schema.Boolean,
  source: Schema.String,
  name: Schema.String,
  args: Schema.String,
  allowAlways: Schema.Boolean,
  /** When the call was held, in epoch ms on the machine's clock. */
  created: Schema.Number,
  /** When a still-waiting call ends, on the same clock. */
  expires: Schema.optionalKey(Schema.Number),
  state: Schema.Literals(["pending", "running", "ran", "failed", "refused", "expired", "unknown"]),
  actor: Schema.String,
  reason: Schema.String,
  /** Where its card opens. The server sets it. */
  locator: Schema.optionalKey(NeedsLocator),
});
export type CallApproval = typeof CallApproval.Type;
/**
 * A copy of a company server in the person's own agent settings, as a chat's latest agent session met
 * it. `off` is false when the Hub could not turn it off.
 */
export const OwnCopy = Schema.Struct({
  settings: Schema.Literals(["Claude", "Codex", "Cursor", "OpenCode", "Antigravity"]),
  off: Schema.Boolean,
});
export type OwnCopy = typeof OwnCopy.Type;
/** The relay's last check of a company source. */
export const SourceCheck = Schema.Struct({
  state: Schema.Literals([
    "unchecked",
    "checking",
    "ok",
    "shape_missing",
    "degraded",
    "auth_failed",
    "reachable",
    "down",
  ]),
  checkedAt: Schema.optionalKey(Schema.String),
  /** For `shape_missing`: the capabilities whose required tools the source lacks. */
  incomplete: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SourceCheck = typeof SourceCheck.Type;
/** One company source and this machine's sign-in to it. No token is part of it. */
export const SourceSignIn = Schema.Struct({
  relayOrigin: Schema.String,
  company: Schema.String,
  sourceId: Schema.String,
  title: Schema.String,
  /** The host a sign-in is sent to. */
  address: Schema.String,
  auth: Schema.Literals(["none", "oauth", "bearer_per_person"]),
  state: Schema.Literals(["network", "signed_in", "signed_out", "expired", "refused"]),
  /** Where a person gets a token. */
  help: Schema.optionalKey(Schema.String),
  /** `relay`: the company relay issues the token, so there is nothing to paste. */
  issuer: Schema.optionalKey(Schema.Literal("relay")),
  /** Why the company relay gave no token, in its own words. */
  problem: Schema.optionalKey(Schema.String),
  /** The sign-in page, while one is waiting. */
  authorizationUrl: Schema.optionalKey(Schema.String),
  /** Only in a thread's rows, and only when the person has such a copy. */
  ownCopy: Schema.optionalKey(OwnCopy),
  /** Absent when the relay sent none this machine can read. */
  check: Schema.optionalKey(SourceCheck),
});
export type SourceSignIn = typeof SourceSignIn.Type;
const signInTarget = { relayOrigin: Schema.NonEmptyString, sourceId: Schema.NonEmptyString };
/** What a person does about one sign-in. A pasted token or address travels redacted. */
export const SignInAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("start"), ...signInTarget }),
  Schema.Struct({
    kind: Schema.Literal("finish"),
    callbackUrl: Schema.RedactedFromValue(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("token"),
    ...signInTarget,
    token: Schema.RedactedFromValue(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("sign_out"), ...signInTarget }),
]);
export type SignInAction = typeof SignInAction.Type;

export const WorkspaceAccountInput = Schema.Struct({
  workspaceId: pluginTarget,
  change: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("choose"),
        instanceId: Schema.NonEmptyString,
        share: Schema.Boolean,
        confirmation: Schema.NonEmptyString,
      }),
      Schema.Struct({ kind: Schema.Literal("clear") }),
    ]),
  ),
});
export type WorkspaceAccountInput = typeof WorkspaceAccountInput.Type;
export const WorkspaceAccountView = Schema.Struct({
  selected: Schema.NullOr(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  choices: Schema.Array(
    Schema.Struct({
      instanceId: Schema.String,
      label: Schema.String,
      login: Schema.optionalKey(Schema.String),
      confirmation: Schema.optionalKey(Schema.String),
      shared: Schema.Boolean,
    }),
  ),
});
export type WorkspaceAccountView = typeof WorkspaceAccountView.Type;
export const WorkspaceClaudePreview = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  launchWorkspace: Schema.optionalKey(Schema.NonEmptyString),
  instanceId: Schema.NonEmptyString,
  model: Schema.optionalKey(Schema.NonEmptyString),
  implicit: Schema.Boolean,
  /** The instance an existing thread runs on. It can only add a hold. */
  previousId: Schema.optionalKey(Schema.NonEmptyString),
});
export type WorkspaceClaudePreview = typeof WorkspaceClaudePreview.Type;
export const PLUGIN_RPCS = [
  Rpc.make("banneretWorkspaces.claudePreview", {
    payload: WorkspaceClaudePreview,
    success: Schema.Struct({
      instanceId: Schema.optionalKey(Schema.String),
      /** Text for the person. Clients decide from `code`, never from this. */
      hold: Schema.optionalKey(Schema.String),
      code: Schema.optionalKey(Schema.String),
      /** "personal" is the Default workspace. Absent when the machine could not tell. */
      workspace: Schema.optionalKey(Schema.String),
      /** The workspace's instance for this thread, set only when the pick is why it is held. */
      reselect: Schema.optionalKey(Schema.String),
    }),
    error: levels.error,
  }),
  Rpc.make("banneretWorkspaces.claudeAccount", {
    payload: WorkspaceAccountInput,
    success: WorkspaceAccountView,
    error: levels.error,
  }),
  Rpc.make("plugins.signIns", {
    stream: true,
    payload: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
    success: Schema.Array(SourceSignIn),
    error: levels.error,
  }),
  // One command for every action: the server's RPC group is near the compiler's type depth limit.
  Rpc.make("plugins.signIn", {
    payload: Schema.Struct({ action: SignInAction }),
    success: Schema.Void,
    error: levels.error,
  }),
  Rpc.make("plugins.approvals", {
    stream: true,
    payload: Schema.Union([
      Schema.Struct({ threadId: ThreadId }),
      Schema.Struct({ workspaceId: Schema.NonEmptyString }),
    ]),
    success: Schema.Array(CallApproval),
    error: levels.error,
  }),
  Rpc.make("plugins.decide", {
    payload: Schema.Struct({
      id: Schema.NonEmptyString,
      choice: Schema.Literals(["once", "always", "refuse", "dismiss"]),
      reason: Schema.String,
    }),
    success: CallApproval,
    error: levels.error,
  }),
  Rpc.make("plugins.levels", { payload: Schema.Struct(thread), ...levels }),
  Rpc.make("plugins.setLevel", {
    payload: Schema.Struct({ ...thread, source: Schema.NonEmptyString, level: ToolLevel }),
    ...levels,
  }),
  Rpc.make("plugins.view", {
    payload: Schema.Struct({
      relayOrigin: Schema.NonEmptyString,
      id: Schema.NonEmptyString,
      url: Schema.NonEmptyString,
    }),
    success: Schema.String,
    error: levels.error,
  }),
  Rpc.make("plugins.list", { payload: Schema.Struct(workspace), ...result }),
  Rpc.make("plugins.preview", {
    payload: Schema.Struct({
      ...workspace,
      endpoint: Schema.NonEmptyString,
      manifestUrl: Schema.optional(Schema.String),
    }),
    success: preview,
    error: result.error,
  }),
  Rpc.make("plugins.add", {
    payload: Schema.Struct({
      ...workspace,
      endpoint: Schema.NonEmptyString,
      manifestUrl: Schema.optional(Schema.String),
      token: Schema.RedactedFromValue(Schema.String),
      reviewId: Schema.optional(Schema.String),
    }),
    ...result,
  }),
  Rpc.make("plugins.remove", {
    payload: Schema.Struct({ ...workspace, source: Schema.String }),
    ...result,
  }),
] as const;
export const PLUGIN_SCOPES = {
  "banneretWorkspaces.claudeAccount": AuthProvidersManageScope,
  "banneretWorkspaces.claudePreview": AuthOrchestrationReadScope,
  "plugins.signIns": AuthEnvironmentMaintainScope,
  "plugins.signIn": AuthEnvironmentMaintainScope,
  "plugins.approvals": AuthEnvironmentMaintainScope,
  "plugins.decide": AuthEnvironmentMaintainScope,
  "plugins.levels": AuthEnvironmentMaintainScope,
  "plugins.setLevel": AuthEnvironmentMaintainScope,
  "plugins.view": AuthEnvironmentMaintainScope,
  "plugins.list": AuthEnvironmentMaintainScope,
  "plugins.preview": AuthEnvironmentMaintainScope,
  "plugins.add": AuthEnvironmentMaintainScope,
  "plugins.remove": AuthEnvironmentMaintainScope,
} as const;
export const PLUGIN_AGGREGATES = {
  "banneretWorkspaces.claudeAccount": "banneret-plugins",
  "banneretWorkspaces.claudePreview": "banneret-plugins",
  "plugins.signIns": "banneret-plugins",
  "plugins.signIn": "banneret-plugins",
  "plugins.approvals": "banneret-plugins",
  "plugins.decide": "banneret-plugins",
  "plugins.levels": "banneret-plugins",
  "plugins.setLevel": "banneret-plugins",
  "plugins.view": "banneret-plugins",
  "plugins.list": "banneret-plugins",
  "plugins.preview": "banneret-plugins",
  "plugins.add": "banneret-plugins",
  "plugins.remove": "banneret-plugins",
} as const;

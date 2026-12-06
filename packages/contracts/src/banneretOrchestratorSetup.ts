// Banneret Hub: the Setup tab's Machines, Access and Rules and skills sections for one orchestrator
// (docs/hub/prd/PRD-ORCH-thread-header.md, R4). Reads come from stores the Hub already has; nothing here is a store.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

export const ORCHESTRATOR_SETUP_METHOD = "server.banneretOrchestratorSetup" as const;

/** A machine the orchestrator can use. Load and disk are percentages, null where the machine reports none. */
export const SetupMachine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** `company` comes from the company relay; `own` is this machine and the person's linked machines. */
  group: Schema.Literals(["company", "own"]),
  online: Schema.Boolean,
  /** When an offline machine was last heard from. */
  offlineSince: Schema.NullOr(Schema.String),
  loadPercent: Schema.NullOr(Schema.Int),
  diskPercent: Schema.NullOr(Schema.Int),
  /** A plain-words warning, or null. */
  warning: Schema.NullOr(Schema.String),
});
export type SetupMachine = typeof SetupMachine.Type;

/** What an access row removes: a linked machine this one reaches, or a grant a linked thread holds here. */
export const SetupAccessRef = Schema.Union([
  Schema.Struct({ type: Schema.Literal("link"), environmentId: EnvironmentId }),
  Schema.Struct({ type: Schema.Literal("grant"), linkId: Schema.String, threadId: ThreadId }),
]);
export type SetupAccessRef = typeof SetupAccessRef.Type;

export const SetupAccess = Schema.Struct({
  /** `reach`: access this orchestrator has been given. `reached`: access it has given. */
  direction: Schema.Literals(["reach", "reached"]),
  ref: SetupAccessRef,
  title: Schema.String,
  /** The access level of a link, or null for a grant. */
  access: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  state: Schema.Literals(["active", "expired", "unreachable"]),
});
export type SetupAccess = typeof SetupAccess.Type;

export const SetupRule = Schema.Struct({
  title: Schema.String,
  description: Schema.String,
  /** The layer it comes from. */
  source: Schema.Literals(["Company", "Project", "Personal", "Built-in"]),
  skill: Schema.Boolean,
  /** The company locked it, so no later layer replaces it. */
  locked: Schema.Boolean,
});
export type SetupRule = typeof SetupRule.Type;

export const SetupTab = Schema.Struct({
  machines: Schema.Array(SetupMachine),
  access: Schema.Array(SetupAccess),
  rules: Schema.Array(SetupRule),
});
export type SetupTab = typeof SetupTab.Type;

export class OrchestratorSetupError extends Schema.TaggedError<OrchestratorSetupError>()(
  "OrchestratorSetupError",
  {
    code: Schema.Literals(["not_orchestrator", "not_person", "not_found", "unavailable"]),
    message: Schema.String,
  },
) {}

/** `read` is the tab; `removeAccess` is a person's write and answers with the tab as it stands after. */
export const OrchestratorSetupRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), scope: Schema.NonEmptyString, threadId: ThreadId }),
  Schema.Struct({
    kind: Schema.Literal("removeAccess"),
    scope: Schema.NonEmptyString,
    threadId: ThreadId,
    access: SetupAccessRef,
  }),
]);
export type OrchestratorSetupRequest = typeof OrchestratorSetupRequest.Type;

export const orchestratorSetupRpc = Rpc.make(ORCHESTRATOR_SETUP_METHOD, {
  payload: OrchestratorSetupRequest,
  success: SetupTab,
  error: Schema.Union([EnvironmentAuthorizationError, OrchestratorSetupError]),
});

export const ORCHESTRATOR_SETUP_RPC_SCOPES = {
  [ORCHESTRATOR_SETUP_METHOD]: AuthOrchestrationOperateScope,
} as const;
export const ORCHESTRATOR_SETUP_RPC_AGGREGATES = {
  [ORCHESTRATOR_SETUP_METHOD]: "orchestration",
} as const;

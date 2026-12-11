import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { RunId, ThreadId } from "./baseSchemas.ts";

const relayOrigin = Schema.optionalKey(Schema.String);
const PauseTarget = Schema.Struct({ relayOrigin });

export const PauseAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("resumeLocal"),
    relayOrigin: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({ kind: Schema.Literals(["pause", "resume", "stopAll"]), relayOrigin }),
  Schema.Struct({ kind: Schema.Literal("stop"), threadId: ThreadId, runId: RunId, relayOrigin }),
]);
export type PauseAction = typeof PauseAction.Type;

const CompanyPauseInput = Schema.Struct({ relayOrigin: Schema.String, paused: Schema.Boolean });
export type CompanyPauseInput = typeof CompanyPauseInput.Type;

const PauseRun = Schema.Struct({ threadId: ThreadId, runId: RunId, title: Schema.String });

export const PauseStatus = Schema.Struct({
  paused: Schema.Boolean,
  held: Schema.Number,
  localPaused: Schema.optionalKey(Schema.Boolean),
  waiting: Schema.optionalKey(Schema.String),
  discarded: Schema.optionalKey(Schema.Number),
  targets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        relayOrigin: Schema.String,
        name: Schema.String,
        paused: Schema.optionalKey(Schema.Boolean),
        supported: Schema.optionalKey(Schema.Boolean),
        waiting: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  stop: Schema.optionalKey(
    Schema.Struct({
      interruptionError: Schema.optionalKey(Schema.String),
      pauseError: Schema.optionalKey(Schema.String),
    }),
  ),
  company: Schema.optionalKey(
    Schema.Struct({
      relayOrigin: Schema.String,
      name: Schema.String,
      paused: Schema.Boolean,
      canChange: Schema.Boolean,
      /** The relay is too old to pause a company; only someone who could change it is told. */
      supported: Schema.optionalKey(Schema.Literal(false)),
    }),
  ),
  running: Schema.Array(PauseRun),
  /** Runs that ignored Stop and were force stopped, since the last resume. */
  forceStopped: Schema.optionalKey(Schema.Array(PauseRun)),
});
export type PauseStatus = typeof PauseStatus.Type;
export class PauseError extends Schema.TaggedError<PauseError>()("PauseError", {
  message: Schema.String,
  code: Schema.String,
  status: Schema.optionalKey(Schema.Number),
}) {}

const RpcError = Schema.Union([EnvironmentAuthorizationError, PauseError]);
export const pauseRpcs = [
  Rpc.make("banneretPause.status", {
    payload: PauseTarget,
    success: PauseStatus,
    error: RpcError,
  }),
  Rpc.make("banneretPause.change", {
    payload: PauseAction,
    success: PauseStatus,
    error: RpcError,
  }),
  Rpc.make("server.banneretCompanyPause", {
    payload: CompanyPauseInput,
    success: PauseStatus,
    error: RpcError,
  }),
] as const;

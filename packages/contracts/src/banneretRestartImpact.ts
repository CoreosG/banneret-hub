// Banneret Hub: what a restart or update would stop, on this machine and on the machines linked to
// it. Read when the confirmation opens. It carries counts and thread titles, never a command line.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, NonNegativeInt } from "./baseSchemas.ts";

export const BANNERET_RESTART_IMPACT_WS_METHOD = "server.banneretRestartImpact" as const;

/**
 * `update` swaps the server under the background service where there is one, which leaves more
 * processes running than a `restart`, which stops the whole server (a desktop reinstall too).
 */
export const BanneretRestartKind = Schema.Literals(["update", "restart"]);
export type BanneretRestartKind = typeof BanneretRestartKind.Type;

export const BanneretRestartImpact = Schema.Struct({
  /** Agent turns running or waiting on the person. */
  replies: NonNegativeInt,
  /** Terminals with a command running. */
  terminalCommands: NonNegativeInt,
  /** Other processes started by agents that this restart ends. */
  otherProcesses: NonNegativeInt,
  /** Threads the three counts above belong to. */
  threads: NonNegativeInt,
  /** `banneret job run` jobs, which keep running. */
  keptJobs: NonNegativeInt,
});
export type BanneretRestartImpact = typeof BanneretRestartImpact.Type;

export const BanneretRestartImpactResult = Schema.Struct({
  /** The machine that answered. null: it could not count, so work may be running. */
  here: Schema.NullOr(
    Schema.Struct({
      ...BanneretRestartImpact.fields,
      /** Titles of some of the threads that have work to stop. */
      threadTitles: Schema.Array(Schema.String),
    }),
  ),
  linked: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      label: Schema.String,
      /** null: unknown, because the machine did not answer in time or cannot count. */
      impact: Schema.NullOr(BanneretRestartImpact),
    }),
  ),
});
export type BanneretRestartImpactResult = typeof BanneretRestartImpactResult.Type;

export const banneretRestartImpactRpc = Rpc.make(BANNERET_RESTART_IMPACT_WS_METHOD, {
  payload: Schema.Struct({
    restart: BanneretRestartKind,
    /** false: count only this machine. */
    linked: Schema.optionalKey(Schema.Boolean),
  }),
  success: BanneretRestartImpactResult,
  error: EnvironmentAuthorizationError,
});

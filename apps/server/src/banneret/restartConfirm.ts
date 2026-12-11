// Banneret Hub: before the command line restarts or stops the service, say what that ends and let
// a person call it off (PRD-MACH-restart-keeps-background-jobs R6).
import { AuthOrchestrationReadScope, type BanneretRestartImpact } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { CliError, Flag, Prompt } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { isServerOwnershipHeld } from "../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { restartImpactPath } from "./httpDispatchCatalog.ts";
import { RestartImpactReply } from "./linkedRestartImpact.ts";

const decodeReply = Schema.decodeUnknownEffect(RestartImpactReply);

export const yesFlag = Flag.Boolean("yes").pipe(
  Flag.withAlias("y"),
  Flag.withDescription("Go ahead without asking. Needed without a terminal when work is running."),
  Flag.withDefault(false),
);

const counted = (count: number, one: string, many: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];

/** Undefined when nothing would end. A machine that could not count is not an idle one. */
export function describeRestartImpact(impact: BanneretRestartImpact | null): string | undefined {
  if (impact === null) return "Count unavailable: could not read what is running.";
  const ending = [
    ...counted(impact.replies, "agent turn running", "agent turns running"),
    ...counted(impact.terminalCommands, "terminal command running", "terminal commands running"),
    ...counted(impact.otherProcesses, "other process", "other processes"),
  ];
  if (ending.length === 0) return undefined;
  const threads = counted(impact.threads, "thread", "threads").map((text) => ` in ${text}`);
  const kept = counted(impact.keptJobs, "job keeps running", "jobs keep running").map(
    (text) => ` ${text}.`,
  );
  return `This stops ${ending.join(", ")}${threads.join("")}.${kept.join("")}`;
}

const readImpact = Effect.fnUntraced(function* (origin: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const http = yield* HttpClient.HttpClient;
  const session = yield* Effect.acquireRelease(
    auth.issueSession({
      scopes: [AuthOrchestrationReadScope],
      subject: "cli",
      label: "t3 cli",
      ttl: Duration.minutes(2),
    }),
    ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
  );
  const reply = yield* http.execute(
    HttpClientRequest.get(new URL(restartImpactPath, origin).toString()).pipe(
      HttpClientRequest.bearerToken(session.token),
    ),
  );
  return (yield* decodeReply(yield* reply.json)).impact;
});

/** What to tell a person before stopping this home's service, if anything. */
export const restartWarning = Effect.fn("BanneretRestartConfirm.warning")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.orElseSucceed(() => Option.none()),
  );
  // Only the service's own server stops with it, and the lock says one really runs.
  if (
    Option.isNone(running) ||
    running.value.serviceManaged !== true ||
    !isServerOwnershipHeld(config.serverRuntimeStatePath)
  ) {
    return undefined;
  }
  const impact = yield* readImpact(running.value.origin).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provideMerge(ServerConfig.layer(config)),
        Layer.provideMerge(FetchHttpClient.layer),
      ),
    ),
    Effect.provideService(References.MinimumLogLevel, "Error"),
    Effect.timeout("10 seconds"),
    // An older or unresponsive server: the count is unknown.
    Effect.orElseSucceed(() => null),
  );
  return describeRestartImpact(impact);
});

export class RestartNotConfirmedError extends Schema.TaggedError<RestartNotConfirmedError>()(
  "BanneretRestartNotConfirmedError",
  {},
) {
  override get message(): string {
    return "Nothing was changed: there is no terminal to ask on. Rerun with --yes to go ahead.";
  }

  override get [CliError.userMessage]() {
    return this.message;
  }
}

/** False when the person said no. Without a terminal to ask on, only `--yes` goes ahead. */
export const confirmRestart = Effect.fn("BanneretRestartConfirm.confirm")(function* (input: {
  readonly warning: string | undefined;
  readonly assumeYes: boolean;
  readonly question: string;
}) {
  if (input.warning === undefined) return true;
  yield* Console.log(input.warning);
  if (input.assumeYes) return true;
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    return yield* new RestartNotConfirmedError();
  }
  return yield* Prompt.run(Prompt.Confirm({ message: input.question, initial: false })).pipe(
    Effect.catchTags({ QuitError: () => Effect.succeed(false) }),
  );
});

/** Counts what stopping this home's service ends, and asks when that is more than nothing. */
export const confirmServiceStop = (input: {
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly assumeYes: boolean;
  readonly question: string;
}) =>
  restartWarning(input.config).pipe(
    Effect.flatMap((warning) => confirmRestart({ ...input, warning })),
  );

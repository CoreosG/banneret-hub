// Banneret Hub: `thread cross-workspace grant|revoke|list`. A person runs these on this machine;
// no MCP tool grants or revokes, so an agent cannot widen its own reach.
import { type AuthSessionId, ThreadId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import { Argument, Command, GlobalFlag } from "effect/cli";

import { SessionStore } from "../auth/SessionStore.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";

/**
 * A local CLI session lives five minutes (EnvironmentAuth's `localCli` issue). The command moves
 * that out each minute while it runs, so a crashed command leaves at most five minutes behind.
 * Where no session store is provided (tests with mocked auth), the session just ends on time.
 */
export const keepLocalCliSessionAlive = (sessionId: AuthSessionId) =>
  Effect.serviceOption(SessionStore).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (sessions) =>
          DateTime.now.pipe(
            Effect.flatMap((now) =>
              sessions.extend(sessionId, DateTime.add(now, { minutes: 5 }), Duration.seconds(30)),
            ),
            Effect.ignore,
            Effect.delay(Duration.minutes(1)),
            Effect.repeat(Schedule.forever),
            Effect.forkScoped,
          ),
      }),
    ),
  );

class CrossWorkspaceError extends Schema.TaggedError<CrossWorkspaceError>()("CrossWorkspaceError", {
  detail: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

const isCrossWorkspaceError = Schema.is(CrossWorkspaceError);
const threadArgument = Argument.String("thread").pipe(Argument.withDescription("Thread id."));

const withGrants = Effect.fn("Banneret.crossWorkspaceCli")(
  function* <A>(
    flags: { readonly baseDir: Option.Option<string> },
    run: (
      grants: Effect.Success<typeof crossWorkspaceGrants>,
    ) => Effect.Effect<A, CrossWorkspaceError | SqlError.SqlError>,
  ) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      quietLogs: true,
    });
    return yield* Effect.gen(function* () {
      const grants = yield* crossWorkspaceGrants;
      yield* grants.ready;
      return yield* run(grants);
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerCliConfig.pipe(Layer.provide(ServerConfig.layer(config))),
      ),
      Effect.catchTags({
        SqlError: (cause) =>
          new CrossWorkspaceError({
            detail: `Could not use the grants in ${config.dbPath}: ${cause.message}`,
          }),
      }),
    );
  },
  Effect.tapError((error) =>
    isCrossWorkspaceError(error) ? Console.error(error.message) : Effect.void,
  ),
);

const decodeThreadIdValue = Schema.decodeUnknownEffect(ThreadId);
const decodeThreadId = (value: string) =>
  decodeThreadIdValue(value.trim()).pipe(
    Effect.mapError(() => new CrossWorkspaceError({ detail: `'${value}' is not a thread id.` })),
  );

const grantCommand = Command.make("grant", {
  ...projectLocationFlags,
  thread: threadArgument,
}).pipe(
  Command.withDescription(
    "Let one thread list, read, message and wait on threads in every workspace on this machine.",
  ),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        yield* grants.grant(threadId);
        yield* Console.log(`${threadId} can now reach threads in every workspace here.`);
      }),
    ),
  ),
);

const revokeCommand = Command.make("revoke", {
  ...projectLocationFlags,
  thread: threadArgument,
}).pipe(
  Command.withDescription("Return a thread to its own workspace."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        yield* grants.revoke(threadId);
        yield* Console.log(`${threadId} now reaches only its own workspace.`);
      }),
    ),
  ),
);

const listCommand = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List the threads that reach every workspace here."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      grants.list.pipe(
        Effect.flatMap((ids) =>
          ids.length === 0
            ? Console.log("No thread reaches other workspaces.")
            : Effect.forEach(ids, (id) => Console.log(id), { discard: true }),
        ),
      ),
    ),
  ),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const crossWorkspaceCommand = Command.make("cross-workspace").pipe(
  Command.unlisted,
  Command.withDescription(
    "Let a chosen orchestrator thread reach threads in every workspace on this machine. Off by default.",
  ),
  Command.withSubcommands([grantCommand, revokeCommand, listCommand]),
);

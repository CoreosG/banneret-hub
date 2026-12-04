// Banneret Hub: `thread cross-workspace grant|revoke|list`. A person runs these on this machine;
// no MCP tool grants or revokes, so an agent cannot widen its own reach. `--from` names a linked
// environment, for a thread there that calls this machine through its link.
import { type AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts";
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
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";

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
const fromFlag = Flag.String("from").pipe(
  Flag.withDescription("The linked environment the thread is on. Leave out for a thread here."),
  Flag.optional,
);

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
const decodeEnvironmentIdValue = Schema.decodeUnknownEffect(EnvironmentId);
const decodeFrom = (from: Option.Option<string>) =>
  Option.match(from, {
    onNone: () => Effect.undefined,
    onSome: (value) =>
      decodeEnvironmentIdValue(value.trim()).pipe(
        Effect.mapError(
          () => new CrossWorkspaceError({ detail: `'${value}' is not an environment id.` }),
        ),
      ),
  });
const named = (threadId: ThreadId, from: EnvironmentId | undefined) =>
  from === undefined ? threadId : `${threadId} on ${from}`;

const grantCommand = Command.make("grant", {
  ...projectLocationFlags,
  from: fromFlag,
  thread: threadArgument,
}).pipe(
  Command.withDescription(
    "Let one thread list, read, message and wait on threads in every workspace on this machine.",
  ),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        const from = yield* decodeFrom(flags.from);
        yield* grants.grant(threadId, from);
        yield* Console.log(
          from === undefined
            ? `${threadId} can now reach threads in every workspace here.`
            : `${named(threadId, from)} can reach threads by id in every workspace here. This release only logs the check.`,
        );
      }),
    ),
  ),
);

const revokeCommand = Command.make("revoke", {
  ...projectLocationFlags,
  from: fromFlag,
  thread: threadArgument,
}).pipe(
  Command.withDescription("Return a thread to its own workspace."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        const from = yield* decodeFrom(flags.from);
        yield* grants.revoke(threadId, from);
        yield* Console.log(`${named(threadId, from)} now reaches only its own workspace.`);
      }),
    ),
  ),
);

const listCommand = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List the threads that reach every workspace here."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants) =>
      Effect.gen(function* () {
        const local = yield* grants.list;
        const peers = yield* grants.listPeers;
        if (local.length + peers.length === 0)
          return yield* Console.log("No thread reaches other workspaces.");
        yield* Effect.forEach(local, (id) => Console.log(id), { discard: true });
        yield* Effect.forEach(
          peers,
          (peer) =>
            Console.log(
              [`${peer.threadId} from ${peer.environmentId}`, peer.title]
                .filter((part) => part !== null)
                .join("  "),
            ),
          { discard: true },
        );
      }),
    ),
  ),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const crossWorkspaceCommand = Command.make("cross-workspace").pipe(
  Command.unlisted,
  Command.withDescription(
    "Let a chosen orchestrator thread, here or on a linked environment, reach threads in every workspace on this machine. Off by default.",
  ),
  Command.withSubcommands([grantCommand, revokeCommand, listCommand]),
);

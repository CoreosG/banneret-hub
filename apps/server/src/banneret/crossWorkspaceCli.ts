// Banneret Hub: `thread cross-workspace grant|revoke|list`. A person runs these on this machine;
// no MCP tool grants or revokes, so an agent cannot widen its own reach. A linked thread's grant
// names the link session here it calls through: `--link` names it, `--from` finds it by the
// environment it said it comes from when it was paired.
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
import { type LinkSession, type OutgoingLink, linkSessions } from "./peerLinkEnvironment.ts";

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
const linkFlag = Flag.String("link").pipe(
  Flag.withDescription(
    "The link session here the thread calls through, when --from is not enough.",
  ),
  Flag.optional,
);

const withGrants = Effect.fn("Banneret.crossWorkspaceCli")(
  function* <A>(
    flags: { readonly baseDir: Option.Option<string> },
    run: (
      grants: Effect.Success<typeof crossWorkspaceGrants>,
      links: Effect.Success<typeof linkSessions>,
    ) => Effect.Effect<A, CrossWorkspaceError | SqlError.SqlError>,
  ) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      quietLogs: true,
    });
    return yield* Effect.gen(function* () {
      const grants = yield* crossWorkspaceGrants;
      yield* grants.ready;
      return yield* run(grants, yield* linkSessions);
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
const describeLink = (link: LinkSession) =>
  [link.linkId, link.label ?? "(no name)", link.environmentId ?? "not recorded"].join("  ");
const describeOutgoing = (link: OutgoingLink) => [link.environmentId, link.label].join("  ");
/** Grants go on the session an environment opened here, never on this machine's own link to it. */
const OUTGOING_NOTE =
  "That is this machine's own link to it (it calls them, so a grant on it does nothing). A grant goes on a session that environment opened here: on that machine, link to this one with a pairing code made here.";

/**
 * The link session a linked thread's grant names. `--link` names one live session; `--from` finds
 * the one live link that said it comes from that environment, and refuses when several or none
 * did. A link's name never stands in for its environment, and an environment is never recorded
 * after pairing, so a link paired without one is granted only by `--link`.
 */
const resolveLink = Effect.fn("Banneret.crossWorkspaceResolveLink")(function* (
  links: Effect.Success<typeof linkSessions>,
  flags: { readonly from: Option.Option<string>; readonly link: Option.Option<string> },
) {
  const from = yield* decodeFrom(flags.from);
  if (Option.isSome(flags.link)) {
    const link = yield* links.live(flags.link.value.trim());
    if (link === undefined) {
      const outgoing = (yield* links.outgoing).find(
        (own) => own.environmentId === flags.link.value.trim(),
      );
      return yield* new CrossWorkspaceError({
        detail:
          outgoing === undefined
            ? `No live link session ${flags.link.value} here. List them with: t3 thread cross-workspace list`
            : `${flags.link.value} is this machine's link to ${outgoing.label}, not a session here. ${OUTGOING_NOTE}`,
      });
    }
    if (from !== undefined && link.environmentId !== from)
      return yield* new CrossWorkspaceError({
        detail: `Link ${link.linkId} did not come from ${from}.`,
      });
    return link;
  }
  if (from === undefined) return undefined;
  const matching = yield* links.from(from);
  if (matching.length === 1) return matching[0];
  const candidates = matching.length > 0 ? matching : yield* links.all;
  return yield* new CrossWorkspaceError({
    detail: [
      matching.length > 0
        ? `Several links here came from ${from}. Name one with --link <id>:`
        : `No link on this machine records environment ${from}. The environment records itself when it links to this machine: on ${from}, link to this one with a pairing code made here (this machine's own link to it records nothing here). Or grant with --link <id> from this list:`,
      ...candidates.map(describeLink),
    ].join("\n"),
  });
});

const named = (threadId: ThreadId, link: LinkSession | undefined) =>
  link === undefined
    ? threadId
    : `${threadId} through link ${link.linkId} (${link.label ?? "no name"})`;

const grantCommand = Command.make("grant", {
  ...projectLocationFlags,
  from: fromFlag,
  link: linkFlag,
  thread: threadArgument,
}).pipe(
  Command.withDescription(
    "Let one thread list, read, message and wait on threads in every workspace on this machine.",
  ),
  Command.withHandler((flags) =>
    withGrants(flags, (grants, links) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        const link = yield* resolveLink(links, flags);
        yield* grants.grant(threadId, link?.linkId);
        yield* Console.log(
          link === undefined
            ? `${threadId} can now reach threads in every workspace here.`
            : `${named(threadId, link)} can now reach threads by id in every workspace here.`,
        );
      }),
    ),
  ),
);

const revokeCommand = Command.make("revoke", {
  ...projectLocationFlags,
  from: fromFlag,
  link: linkFlag,
  thread: threadArgument,
}).pipe(
  Command.withDescription("Return a thread to its own workspace."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants, links) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        // A link that ended can still hold a grant; `--link` revokes it whether or not it is live.
        const link = Option.isSome(flags.link)
          ? { linkId: flags.link.value.trim(), label: null, environmentId: null }
          : yield* resolveLink(links, flags);
        yield* grants.revoke(threadId, link?.linkId);
        yield* Console.log(`${named(threadId, link)} now reaches only its own workspace.`);
      }),
    ),
  ),
);

const listCommand = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List the threads that reach every workspace here, and the live links."),
  Command.withHandler((flags) =>
    withGrants(flags, (grants, links) =>
      Effect.gen(function* () {
        const local = yield* grants.list;
        const linked = yield* grants.listLinks;
        const labels = yield* links.labels(linked.map((grant) => grant.linkId));
        const outgoing = yield* links.outgoing;
        if (local.length + linked.length === 0)
          yield* Console.log("No thread reaches other workspaces.");
        yield* Effect.forEach(local, (id) => Console.log(id), { discard: true });
        yield* Effect.forEach(
          linked,
          (grant) => {
            const link = labels.get(grant.linkId);
            const own = outgoing.find((o) => o.environmentId === grant.linkId);
            return Console.log(
              [
                grant.threadId,
                `link ${grant.linkId}`,
                link?.label ??
                  (own === undefined
                    ? "(ended)"
                    : `(this machine's link to ${own.label}, not a session here: grants nothing)`),
                link === undefined && own !== undefined
                  ? null
                  : (link?.environmentId ?? "(environment not recorded)"),
                grant.title,
              ]
                .filter((part) => part !== null)
                .join("  "),
            );
          },
          { discard: true },
        );
        const live = yield* links.all;
        if (live.length > 0) {
          yield* Console.log(
            "\nIncoming links: environments that link to this machine (id, name, environment). A grant goes on one of these:",
          );
          yield* Effect.forEach(live, (link) => Console.log(describeLink(link)), {
            discard: true,
          });
        }
        if (outgoing.length > 0) {
          yield* Console.log(
            "\nOutgoing links: this machine's links to other environments (environment, name). A grant never goes on these:",
          );
          yield* Effect.forEach(outgoing, (link) => Console.log(describeOutgoing(link)), {
            discard: true,
          });
        }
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

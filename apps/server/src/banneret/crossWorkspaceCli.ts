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
  Flag.withDescription(
    "With list: show only the sessions that claim this environment. The claim is the peer's own and is not verified, so --from never picks a link.",
  ),
  Flag.optional,
);
const linkFlag = Flag.String("link").pipe(
  Flag.withDescription(
    "The link session here the thread calls through. A grant for a linked thread needs it: see `list`.",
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
const claim = (link: LinkSession) =>
  link.environmentId === null
    ? "claims no environment"
    : `claims environment ${link.environmentId} (the peer's own claim, not verified)`;
const describeLink = (link: LinkSession) =>
  [link.linkId, link.label ?? "(no name)", claim(link), `paired ${link.pairedAt}`].join("  ");
const describeOutgoing = (link: OutgoingLink) => [link.environmentId, link.label].join("  ");
const SEE_LIST = "List the sessions with: t3 thread cross-workspace list";

/**
 * The link session a linked thread's grant names: only `--link` picks one, a live session a
 * pairing handshake issued. The environment a peer claims in that handshake is its own word, so
 * `--from` never picks a link; given with `--link` it only has to match the claim.
 */
const resolveLink = Effect.fn("Banneret.crossWorkspaceResolveLink")(function* (
  links: Effect.Success<typeof linkSessions>,
  flags: { readonly from: Option.Option<string>; readonly link: Option.Option<string> },
) {
  const from = yield* decodeFrom(flags.from);
  if (Option.isSome(flags.link)) {
    const named = flags.link.value.trim();
    const link = yield* links.live(named);
    if (link === undefined) {
      const outgoing = (yield* links.outgoing).some((own) => own.environmentId === named);
      return yield* new CrossWorkspaceError({
        detail: outgoing
          ? `${named} is one of this machine's own outgoing links, not a session here, so a grant on it does nothing. ${SEE_LIST}`
          : `No live link session ${named} here. ${SEE_LIST}`,
      });
    }
    if (from !== undefined && link.environmentId !== from)
      return yield* new CrossWorkspaceError({
        detail: `Session ${link.linkId} does not claim ${from}. ${SEE_LIST} --from ${from}`,
      });
    return link;
  }
  if (from !== undefined)
    return yield* new CrossWorkspaceError({
      detail: `--from does not pick a link: the environment a peer names is its own claim, and nothing proves it owns that environment. Name the session with --link <session id>. ${SEE_LIST} --from ${from}`,
    });
  return undefined;
});

const named = (threadId: ThreadId, link: Pick<LinkSession, "linkId" | "label"> | undefined) =>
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
          ? { linkId: flags.link.value.trim(), label: null }
          : yield* resolveLink(links, flags);
        yield* grants.revoke(threadId, link?.linkId);
        yield* Console.log(`${named(threadId, link)} now reaches only its own workspace.`);
      }),
    ),
  ),
);

const listCommand = Command.make("list", { ...projectLocationFlags, from: fromFlag }).pipe(
  Command.withDescription(
    "List the threads that reach every workspace here, and the live links. --from shows only the sessions that claim an environment.",
  ),
  Command.withHandler((flags) =>
    withGrants(flags, (grants, links) =>
      Effect.gen(function* () {
        const from = yield* decodeFrom(flags.from);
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
            const own = outgoing.some((o) => o.environmentId === grant.linkId);
            return Console.log(
              [
                grant.threadId,
                `link ${grant.linkId}`,
                link === undefined
                  ? own
                    ? "(one of this machine's own outgoing links, not a session here: grants nothing)"
                    : "(ended)"
                  : [link.label ?? "(no name)", claim(link)].join("  "),
                grant.title,
              ]
                .filter((part) => part !== null)
                .join("  "),
            );
          },
          { discard: true },
        );
        const live = from === undefined ? yield* links.all : yield* links.from(from);
        if (live.length > 0 || from !== undefined) {
          yield* Console.log(
            from === undefined
              ? "\nIncoming links: sessions a pairing here issued (id, name, claimed environment, when). A grant goes on one, named with --link <session id>. The environment is the peer's own claim and is not verified:"
              : `\nIncoming links that claim ${from}. The claim is the peer's own and is not verified; a grant still needs --link <session id>:`,
          );
          yield* Effect.forEach(live, (link) => Console.log(describeLink(link)), {
            discard: true,
          });
        }
        if (outgoing.length > 0 && from === undefined) {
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

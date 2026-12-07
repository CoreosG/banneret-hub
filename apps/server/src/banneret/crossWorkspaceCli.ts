// Banneret Hub: `thread cross-workspace grant|revoke|list`. Anyone with a shell can run these, so `grant` and
// `revoke` only record a request that a person confirms in the app (personRequests.ts). No MCP tool grants.
// A linked thread's grant names the link session it calls through: `--link` names it; `--from` only narrows.
import { AuthAccessWriteScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as SqlError from "effect/sql/SqlError";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { type LinkSession, type OutgoingLink, linkSessions } from "./peerLinkEnvironment.ts";
import { personRequests, type PersonRequestAction } from "./personRequests.ts";
import { isVerifiedPersonSession } from "./personSession.ts";

class CrossWorkspaceError extends Schema.TaggedError<CrossWorkspaceError>()("CrossWorkspaceError", {
  detail: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

const isCrossWorkspaceError = Schema.is(CrossWorkspaceError);
const threadArgument = Argument.String("thread").pipe(
  Argument.withDescription("Thread id."),
  Argument.optional,
);
const cancelFlag = Flag.String("cancel").pipe(
  Flag.withDescription("Withdraw a pending request with its private receipt."),
  Flag.optional,
);
const personTokenFlag = Flag.Boolean("person-token-stdin").pipe(
  Flag.withDescription(
    "Read a confirmed device's bearer token from stdin to withdraw by request id.",
  ),
  Flag.withDefault(false),
);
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
  function* <A, R>(
    flags: { readonly baseDir: Option.Option<string> },
    run: (
      grants: Effect.Success<typeof crossWorkspaceGrants>,
      links: Effect.Success<typeof linkSessions>,
      requests: Effect.Success<typeof personRequests>,
      config: ServerConfig.ServerConfig["Service"],
    ) => Effect.Effect<A, CrossWorkspaceError | SqlError.SqlError, R>,
  ) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      quietLogs: true,
    });
    return yield* Effect.gen(function* () {
      const grants = yield* crossWorkspaceGrants;
      const requests = yield* personRequests;
      yield* requests.ready;
      return yield* run(grants, yield* linkSessions, requests, config);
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

/** The one thing a shell may do for a person: ask. The app asks the person, and the answer is theirs. */
const waiting = (what: string, action: PersonRequestAction, receipt: string | null) =>
  Console.log(
    `Waiting for confirmation in the app: ${what}. The request expires in 24 hours.` +
      (receipt === null
        ? " This change already has an open request."
        : `\nTo withdraw your request: banneret thread cross-workspace ${action} --cancel ${receipt}`),
  );

const requestFlags = {
  ...projectLocationFlags,
  from: fromFlag,
  link: linkFlag,
  thread: threadArgument,
  cancel: cancelFlag,
  personTokenStdin: personTokenFlag,
};

const verifyPersonToken = Effect.fn("Banneret.verifyRequestWithdrawalSession")(
  function* (_config: ServerConfig.ServerConfig["Service"]) {
    const { stdin } = yield* Stdio.Stdio;
    const input = yield* stdin.pipe(
      Stream.decodeText(),
      Stream.scan(
        () => "",
        (token, chunk) => token + chunk,
      ),
      Stream.takeUntil((token) => token.length > 16_384),
      Stream.runLast,
    );
    const token = Option.getOrElse(input, () => "");
    if (token.length > 16_384) return false;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore;
    const verified = yield* sessions.verify(token.trim());
    return (
      verified.proofKeyThumbprint === undefined &&
      verified.scopes.includes(AuthAccessWriteScope) &&
      (yield* isVerifiedPersonSession(verified, auth))
    );
  },
  (effect, config) =>
    effect.pipe(
      Effect.provide(
        EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
      ),
      Effect.orElseSucceed(() => false),
    ),
);

const grantCommand = Command.make("grant", requestFlags).pipe(
  Command.withDescription(
    "Let one thread list, read, message and wait on threads in every workspace on this machine.",
  ),
  Command.withHandler((flags) => requestChange("grant", flags)),
);

const revokeCommand = Command.make("revoke", requestFlags).pipe(
  Command.withDescription("Return a thread to its own workspace."),
  Command.withHandler((flags) => requestChange("revoke", flags)),
);

function requestChange(
  action: PersonRequestAction,
  flags: {
    readonly baseDir: Option.Option<string>;
    readonly from: Option.Option<string>;
    readonly link: Option.Option<string>;
    readonly thread: Option.Option<string>;
    readonly cancel: Option.Option<string>;
    readonly personTokenStdin: boolean;
  },
) {
  return withGrants(flags, (_grants, links, requests, config) =>
    Effect.gen(function* () {
      if (Option.isSome(flags.cancel)) {
        if (Option.isSome(flags.thread) || Option.isSome(flags.from) || Option.isSome(flags.link))
          return yield* new CrossWorkspaceError({
            detail: "Use --cancel without a thread, --from or --link.",
          });
        const person = flags.personTokenStdin && (yield* verifyPersonToken(config));
        if (!(yield* requests.withdraw(action, flags.cancel.value.trim(), person)))
          return yield* new CrossWorkspaceError({
            detail: "No pending request you can withdraw matches that receipt or id.",
          });
        yield* Console.log("Request withdrawn.");
        return;
      }
      if (Option.isNone(flags.thread) || flags.personTokenStdin)
        return yield* new CrossWorkspaceError({
          detail: "Give a thread id to request a change, or use --cancel to withdraw a request.",
        });
      const threadId = yield* decodeThreadId(flags.thread.value);
      // An ended link can still hold a grant. A revoke can name it directly.
      const link =
        action === "revoke" && Option.isSome(flags.link)
          ? { linkId: flags.link.value.trim(), label: null }
          : yield* resolveLink(links, flags);
      const request = yield* requests.askFromCli(action, threadId, link?.linkId);
      const what =
        action === "grant"
          ? `grant ${named(threadId, link)} access to every workspace here`
          : `return ${named(threadId, link)} to its own workspace`;
      yield* waiting(what, action, request.receipt);
    }),
  );
}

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

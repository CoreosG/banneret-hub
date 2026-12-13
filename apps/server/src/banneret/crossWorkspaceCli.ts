import { installStoredWorkspacePolicy } from "./safeguards.ts";
import {
  hasWorkspacePolicy,
  resolveWorkspacePolicy,
  anyWorkspacePolicy,
} from "./workspacePolicy.ts";
// Banneret Hub: `thread cross-workspace grant|revoke|list`. Anyone with a shell can run these, so `grant` only
// records a request that a confirmed device signs in the app (personRequests.ts), and no MCP tool grants.
// `revoke` removes access at once and says whether the grant authority recorded it.
// A linked thread's grant names the link session it calls through: `--link` names it; `--from` only narrows.
import { AuthAccessWriteScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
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
import { crossWorkspaceGrants, grantsOnFor } from "./crossWorkspace.ts";
import { type LinkSession, type OutgoingLink, linkSessions } from "./peerLinkEnvironment.ts";
import { personRequests, type PersonRequestAction } from "./personRequests.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import {
  MAX_WITHDRAWAL_INPUT,
  privateWithdrawalReceiptDirectory,
  readWithdrawalReceiptFile,
  removeReadWithdrawalReceipt,
  withdrawalReceiptFilename,
} from "./withdrawalReceiptFile.ts";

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
const cancelFlag = Flag.Boolean("cancel").pipe(
  Flag.withDescription("Withdraw a pending request. Read its receipt from a file or stdin."),
  Flag.withDefault(false),
);
const receiptFileFlag = Flag.String("receipt-file").pipe(
  Flag.withDescription("With --cancel, read the private withdrawal receipt from this file."),
  Flag.optional,
);
const requestIdFlag = Flag.String("request-id").pipe(
  Flag.withDescription("Withdraw by request id with --cancel and --person-token-stdin."),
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
      yield* installStoredWorkspacePolicy(config.stateDir);
      const grants = yield* crossWorkspaceGrants;
      const requests = yield* personRequests;
      if (yield* hasWorkspacePolicy) yield* requests.ready;
      return yield* run(grants, yield* linkSessions, requests, config);
    }).pipe(
      Effect.scoped,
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
    // oxlint-disable-next-line t3code/require-error-cause -- Report only the CLI input error without echoing the decoder context or stdin.
    Effect.mapError(() => new CrossWorkspaceError({ detail: `'${value}' is not a thread id.` })),
  );
const decodeEnvironmentIdValue = Schema.decodeUnknownEffect(EnvironmentId);
const decodeFrom = (from: Option.Option<string>) =>
  Option.match(from, {
    onNone: () => Effect.undefined,
    onSome: (value) =>
      decodeEnvironmentIdValue(value.trim()).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- Report only the CLI input error without echoing the decoder context or stdin.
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
const waiting = (what: string, receiptPath: string | null) =>
  Console.log(
    `Waiting for confirmation in the app: ${what}. The request expires in 24 hours.` +
      (receiptPath === null
        ? " This change already has an open request."
        : `\nWithdrawal receipt saved to ${receiptPath}`),
  );

const requestFlags = {
  ...projectLocationFlags,
  from: fromFlag,
  link: linkFlag,
  thread: threadArgument,
  cancel: cancelFlag,
  receiptFile: receiptFileFlag,
  requestId: requestIdFlag,
  personTokenStdin: personTokenFlag,
};

const readWithdrawalInput = <E, R>(input: Stream.Stream<Uint8Array, E, R>) =>
  input.pipe(
    Stream.decodeText(),
    Stream.scan(
      () => "",
      (value, chunk) => value + chunk,
    ),
    Stream.takeUntil((value) => value.length > MAX_WITHDRAWAL_INPUT),
    Stream.runLast,
    Effect.map((last) => {
      const value = Option.getOrElse(last, () => "");
      return value.length > MAX_WITHDRAWAL_INPUT ? "" : value.trim();
    }),
  );

const readReceipt = Effect.fn("Banneret.readWithdrawalReceipt")(function* (
  receiptFile: Option.Option<string>,
) {
  if (Option.isSome(receiptFile)) {
    const path = yield* Path.Path;
    return yield* Effect.tryPromise({
      try: () => readWithdrawalReceiptFile(path.resolve(receiptFile.value)),
      catch: () =>
        new CrossWorkspaceError({
          detail: "The receipt file must be a regular file within the size limit.",
        }),
    });
  }
  const { stdin, stdinIsTerminal } = yield* Stdio.Stdio;
  if (yield* stdinIsTerminal)
    return yield* new CrossWorkspaceError({
      detail: "Redirect the receipt to stdin or use --receipt-file.",
    });
  return yield* readWithdrawalInput(stdin).pipe(
    Effect.map((value) => ({ value, source: null })),
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- Report only the CLI input error without echoing the decoder context or stdin.
      () => new CrossWorkspaceError({ detail: "Could not read the receipt from stdin." }),
    ),
  );
});

const saveRequestReceipt = Effect.fn("Banneret.saveWithdrawalReceipt")(function* (
  requests: Effect.Success<typeof personRequests>,
  action: PersonRequestAction,
  threadId: ThreadId,
  linkId: string | undefined,
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileError = new CrossWorkspaceError({
    detail: "Could not save the withdrawal receipt in the private Hub receipts directory.",
  });
  const directory = yield* privateWithdrawalReceiptDirectory(stateDir, true).pipe(
    Effect.mapError(() => fileError),
  );
  return yield* Effect.gen(function* () {
    const { id, receipt } = yield* requests.askFromCli(action, threadId, linkId);
    if (receipt === null) return null;
    const destination = path.join(directory, withdrawalReceiptFilename(id));
    let opened = false;
    return yield* Effect.gen(function* () {
      const file = yield* fs.open(destination, { flag: "wx", mode: 0o600 });
      opened = true;
      yield* file.writeAll(new TextEncoder().encode(receipt + "\n"));
      return destination;
    }).pipe(
      Effect.scoped,
      Effect.tapError(() =>
        Effect.gen(function* () {
          if (opened) yield* fs.remove(destination).pipe(Effect.ignore);
          yield* requests.withdraw(action, receipt, false).pipe(Effect.ignore);
        }),
      ),
      Effect.mapError(() => fileError),
    );
  }).pipe(Effect.uninterruptible);
});

const removeStoredReceipt = Effect.fn("Banneret.removeStoredWithdrawalReceipt")(
  function* (stateDir: string, handle: string) {
    const path = yield* Path.Path;
    const directory = yield* privateWithdrawalReceiptDirectory(stateDir, false);
    const { source } = yield* Effect.tryPromise({
      try: () =>
        readWithdrawalReceiptFile(
          path.join(directory, withdrawalReceiptFilename(handle.split(".", 1)[0]!)),
        ),
      catch: () => new CrossWorkspaceError({ detail: "Could not locate the stored receipt." }),
    });
    yield* removeReadWithdrawalReceipt(source);
  },
  (effect) => effect.pipe(Effect.ignore),
);

const verifyPersonToken = Effect.fn("Banneret.verifyRequestWithdrawalSession")(
  function* (_config: ServerConfig.ServerConfig["Service"]) {
    const { stdin, stdinIsTerminal } = yield* Stdio.Stdio;
    if (yield* stdinIsTerminal) return false;
    const token = yield* readWithdrawalInput(stdin);
    if (token === "") return false;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore;
    const verified = yield* sessions.verify(token);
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
    readonly cancel: boolean;
    readonly receiptFile: Option.Option<string>;
    readonly requestId: Option.Option<string>;
    readonly personTokenStdin: boolean;
  },
) {
  return withGrants(flags, (grants, links, requests, config) =>
    Effect.gen(function* () {
      if (!(yield* hasWorkspacePolicy))
        return yield* Console.log("Cross-workspace approval is disabled.");
      if (flags.cancel) {
        if (action === "revoke")
          return yield* new CrossWorkspaceError({
            detail:
              "Revocations take effect immediately. Restore access from a confirmed device in Settings.",
          });
        if (Option.isSome(flags.thread) || Option.isSome(flags.from) || Option.isSome(flags.link))
          return yield* new CrossWorkspaceError({
            detail: "Use --cancel without a thread, --from or --link.",
          });
        const byId = Option.isSome(flags.requestId);
        if (byId !== flags.personTokenStdin || (byId && Option.isSome(flags.receiptFile)))
          return yield* new CrossWorkspaceError({
            detail:
              "Use --request-id with --person-token-stdin, or supply a receipt by file or stdin.",
          });
        const { value, source } = yield* Option.match(flags.requestId, {
          onNone: () => readReceipt(flags.receiptFile),
          onSome: (id) => Effect.succeed({ value: id.trim(), source: null }),
        });
        const person = byId && (yield* verifyPersonToken(config));
        const withdrawn = yield* Effect.gen(function* () {
          if ((byId && !person) || !(yield* requests.withdraw(action, value, person))) return false;
          if (source !== null) yield* removeReadWithdrawalReceipt(source).pipe(Effect.ignore);
          yield* removeStoredReceipt(config.stateDir, value);
          return true;
        }).pipe(Effect.uninterruptible);
        if (!withdrawn)
          return yield* new CrossWorkspaceError({
            detail: "No pending request you can withdraw matches that receipt or id.",
          });
        yield* Console.log("Request withdrawn.");
        return;
      }
      if (Option.isNone(flags.thread) || flags.personTokenStdin || Option.isSome(flags.requestId))
        return yield* new CrossWorkspaceError({
          detail: "Give a thread id to request a change, or use --cancel to withdraw a request.",
        });
      if (Option.isSome(flags.receiptFile))
        return yield* new CrossWorkspaceError({ detail: "Use --receipt-file only with --cancel." });
      const threadId = yield* decodeThreadId(flags.thread.value);
      // The app lists nothing for an ended link, so nobody could confirm a request about it.
      if (action === "revoke" && Option.isSome(flags.link)) {
        const linkId = flags.link.value.trim();
        if (!(yield* links.labels([linkId])).has(linkId))
          return yield* new CrossWorkspaceError({
            detail: `No such link ${linkId}: no incoming link session here has that id. ${SEE_LIST}`,
          });
        const state = yield* requests.linkState(linkId);
        if (state !== "live") {
          const held = yield* grants.storesLink(linkId, threadId);
          if (state === "ended") yield* requests.deleteLink(linkId, config.stateDir);
          if (!held)
            return yield* new CrossWorkspaceError({
              detail: `${threadId} has no grant through link ${linkId}. ${SEE_LIST}`,
            });
          return yield* Console.log(
            state === "ended"
              ? `Removed the grant for ${threadId} through link ${linkId}, which has ended.`
              : `Link ${linkId} has expired, so the grant for ${threadId} gives no access. It is deleted a week after the expiry.`,
          );
        }
      }
      if (!(yield* resolveWorkspacePolicy("crossWorkspaceGrants", { threadId })))
        return yield* Console.log("Cross-workspace approval is disabled.");
      const link =
        action === "revoke" && Option.isSome(flags.link)
          ? { linkId: flags.link.value.trim(), label: null }
          : yield* resolveLink(links, flags);
      if (action === "revoke") {
        const revoked = yield* requests.askFromCli("revoke", threadId, link?.linkId);
        if (revoked.revocation === "pending")
          return yield* new CrossWorkspaceError({
            detail:
              "Access was removed locally. The grant authority has yet to record the revocation.",
          });
        yield* Console.log(
          revoked.revocation === "revoked"
            ? `Revoked ${named(threadId, link)}. Confirm or restore it in Settings.`
            : `No active grant for ${named(threadId, link)}.`,
        );
        return;
      }
      const receiptPath = yield* saveRequestReceipt(
        requests,
        action,
        threadId,
        link?.linkId,
        config.stateDir,
      );
      yield* waiting(`grant ${named(threadId, link)} access to every workspace here`, receiptPath);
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
        const governed = yield* hasWorkspacePolicy;
        const inspected = governed ? yield* grants.inspect : { local: [], links: [] };
        const local = yield* Effect.filter(inspected.local, (threadId) =>
          grantsOnFor({ threadId, linkId: null }),
        );
        const linked = yield* Effect.filter(inspected.links, grantsOnFor);
        const grantsEnabled =
          (yield* anyWorkspacePolicy("crossWorkspaceGrants")) || local.length + linked.length > 0;
        const labels = yield* links.labels(linked.map((grant) => grant.linkId));
        const outgoing = yield* links.outgoing;
        if (!grantsEnabled)
          yield* Console.log("Local agents can reach threads in every local workspace.");
        else if (local.length + linked.length === 0)
          yield* Console.log("No cross-workspace grants.");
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

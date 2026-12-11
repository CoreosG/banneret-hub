import {
  hasWorkspacePolicy,
  resolveWorkspacePolicy,
  type WorkspacePolicyTarget,
  anyWorkspacePolicy,
} from "./workspacePolicy.ts";
// A Full-access link can reach a thread by ID. With workspace grants on, reaching a thread
// outside the links' own threads needs a grant for the authenticated link and calling thread.
import {
  BanneretCrossWorkspaceError,
  type BanneretPeerGrant,
  type BanneretPeerGrantAct,
  type BanneretPersonRequest,
  CROSS_WORKSPACE_WS_METHODS,
  type OrchestrationV2ThreadShell as ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";

import { ServerConfig } from "../config.ts";
import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { crossWorkspaceLabels } from "./crossWorkspaceLabels.ts";
import { localMachineLabel } from "./deviceConfirmationRefusal.ts";
import { crossWorkspaceGrants, grantsOnFor } from "./crossWorkspace.ts";
import { verifiedPeerSender } from "./peerSenderIdentity.ts";
import { linkSessions } from "./peerLinkEnvironment.ts";
import { personRequests, type PersonRequest } from "./personRequests.ts";

const UNCHECKED = "This could not be checked now. Try again, or decline this request.";

/** What a linked peer did with a thread it named by ID. */
export type PeerReachOp = "read" | "send" | "wait" | "wait-result" | "interrupt" | "command";

/** The fields every cross-workspace decision logs. */
export const peerReachFields = (
  link: McpClientCaller,
  target: ThreadShell,
  op: PeerReachOp,
  targetWorkspace: string | null,
) => ({
  link: link.sessionId,
  callerEnvironment: link.senderThread?.environmentId ?? null,
  callerThread: link.senderThread?.threadId ?? null,
  targetThread: target.id,
  targetWorkspace,
  op,
});

/**
 * Whether `link` may reach `target`, which the caller named by ID. A thread the link started
 * itself needs no grant. With grant policy enabled, an unreadable grant confers no access.
 */
export const makePeerReach = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  const grantedSender = Effect.fn("Banneret.grantedPeerSender")(function* (
    link: McpClientCaller,
    target?: WorkspacePolicyTarget,
  ) {
    if (
      !(yield* resolveWorkspacePolicy("crossWorkspaceGrants", {
        ...(target ?? { anyWorkspace: true }),
        sessionId: link.sessionId,
      }))
    )
      return undefined;
    const sender = yield* verifiedPeerSender(link);
    return sender && (yield* grants.hasLink(link.sessionId, sender.threadId)) ? sender : undefined;
  });
  const reach = Effect.fn("Banneret.peerReach")(function* (
    link: McpClientCaller,
    target: ThreadShell,
    op: PeerReachOp,
    targetWorkspace: Effect.Effect<string | null>,
    release = op === "wait-result",
  ) {
    if (target.linkOrigin?.sessionId === link.sessionId) return true;
    if (link.access !== "full-access") return false;
    if (
      !(yield* resolveWorkspacePolicy("crossWorkspaceGrants", {
        threadId: target.id,
        sessionId: link.sessionId,
      }))
    )
      return true;
    if (release) {
      // Release paths must finish with the grant check, without refreshing the display title.
      return yield* grantedSender(link, { threadId: target.id }).pipe(
        Effect.map(Boolean),
        Effect.orElseSucceed(() => false),
      );
    }
    const fields = peerReachFields(link, target, op, yield* targetWorkspace);
    const lookup = yield* grantedSender(link, { threadId: target.id }).pipe(Effect.result);
    if (lookup._tag === "Failure") {
      yield* Effect.logWarning("Denied cross-workspace access: the grants could not be read", {
        ...fields,
        cause: lookup.failure,
      });
      return false;
    }
    if (lookup.success === undefined) {
      yield* Effect.logInfo("Denied cross-workspace access", fields);
      return false;
    }
    yield* Effect.logInfo("Granted cross-workspace access", fields);
    yield* grants
      .noteLinkTitle(link.sessionId, lookup.success.threadId, lookup.success.title)
      .pipe(Effect.ignore);
    return true;
  });
  return { reach, grantedSender };
});

const failed = (message: string) => () => new BanneretCrossWorkspaceError({ message });

const isoOf = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

/**
 * Settings reads, revokes and answers requests. Granting is the person's: the CLI only asks
 * (personRequests.ts), and a request changes a grant only when `personSession`, whether the calling
 * session is a person's at a device, confirms it here.
 */
export const crossWorkspaceRpcHandlers = Effect.fn("Banneret.crossWorkspaceRpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig;
  const links = yield* Effect.serviceOption(PeerLinks);
  const labelsFor = (targets: Parameters<typeof crossWorkspaceLabels>[0]) =>
    crossWorkspaceLabels(targets).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Option.isSome(links) ? Effect.provideService(PeerLinks, links.value) : (effect) => effect,
      Effect.orElseSucceed(() => new Map()),
    );
  const grants = yield* crossWorkspaceGrants;
  const savedTitles = (threadId: string, linkId: string) =>
    sql<{ title: string | null }>`
    SELECT title FROM banneret_cross_workspace_labels WHERE thread_id = ${threadId} AND link_id = ${linkId}
    UNION ALL SELECT title FROM banneret_cross_workspace_link_grants WHERE thread_id = ${threadId} AND link_id = ${linkId}
  `.pipe(Effect.orElseSucceed(() => []));
  const requests = yield* personRequests;
  const sessions = yield* linkSessions;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const environmentNames = Option.match(links, {
    onNone: () => Effect.succeed(new Map<string, string>()),
    onSome: (peers) =>
      peers.names.pipe(
        Effect.map(
          (names) => new Map<string, string>(names.map((n) => [n.environmentId, n.label])),
        ),
        Effect.orElseSucceed(() => new Map<string, string>()),
      ),
  });
  // The thread as this machine holds it, null when it is not here or is gone.
  const localThread = (threadId: PersonRequest["threadId"]) =>
    Option.match(threads, {
      onNone: () => Effect.undefined,
      onSome: (service) =>
        service.getThreadShell(threadId).pipe(
          Effect.map((shell) =>
            shell === null || shell === undefined || shell.deletedAt ? null : shell,
          ),
          Effect.orElseSucceed(() => undefined),
        ),
    });
  const labelTarget = (session: Effect.Success<typeof sessions.all>[number] | undefined) => ({
    environmentId: session?.environmentId ?? null,
    ...(session?.publicKey && { publicKey: session.publicKey }),
  });
  /** What a request shows, from the ids it holds and what the server knows of them: never CLI text. */
  const described = Effect.fn("Banneret.describePersonRequests")(function* (
    all: ReadonlyArray<PersonRequest>,
  ) {
    const linked = yield* sessions.labels(all.flatMap((row) => row.linkId ?? []));
    const names = yield* environmentNames;
    const host = yield* localMachineLabel;
    const labels = yield* labelsFor(
      all.flatMap(({ linkId, threadId }) =>
        linkId === null ? [] : [{ linkId, threadId, ...labelTarget(linked.get(linkId)) }],
      ),
    );
    return yield* Effect.forEach(all, (row) =>
      Effect.gen(function* () {
        const shell = row.linkId === null ? yield* localThread(row.threadId) : null;
        const session = row.linkId === null ? undefined : linked.get(row.linkId);
        const saved = row.linkId === null ? undefined : labels.get(`${row.linkId}/${row.threadId}`);
        const environmentId = session?.environmentId ?? null;
        const lastTitle =
          row.linkId === null
            ? undefined
            : (yield* savedTitles(row.threadId, row.linkId)).find((candidate) =>
                candidate.title?.trim(),
              )?.title;
        const approval = yield* grants.challenge(row, row.action === "revoke" ? row.id : undefined);
        return {
          id: row.id,
          action: row.action,
          threadId: row.threadId,
          threadTitle: shell?.title ?? saved?.title ?? lastTitle ?? null,
          environmentLabel:
            row.linkId === null
              ? host
              : ((environmentId ? names.get(environmentId) : undefined) ??
                saved?.host ??
                session?.label ??
                null),
          linkId: row.linkId,
          linkLabel: session?.label ?? null,
          environmentId: session?.environmentId ?? null,
          createdAt: isoOf(row.createdAt),
          expiresAt: isoOf(row.expiresAt),
          ...(approval === undefined
            ? {}
            : {
                approval: { authority: approval.authority, revision: approval.revision },
                ...(approval.canRestore ? { canRestore: true } : {}),
              }),
          ...(row.appRevoke ? { appRevoke: true } : {}),
        } satisfies BanneretPersonRequest;
      }),
    );
  });
  /**
   * Why a confirmation cannot apply now. It fails closed: a grant needs a thread that is live here, or a link
   * session that is live, and a missing service or a failed read is a reason, never a pass.
   */
  const cannotApply = Effect.fn("Banneret.cannotApplyPersonRequest")(function* (
    row: PersonRequest,
  ) {
    if (row.action === "revoke") return undefined;
    if (row.linkId !== null) {
      if ((yield* sessions.live(row.linkId)) === undefined)
        return "That link session has ended, so the grant would reach nothing. Decline this request.";
      if (!(yield* savedTitles(row.threadId, row.linkId)).some((candidate) => candidate.title))
        return "The Hub could not verify the thread title on its host. Check the link and reload before confirming.";
      return undefined;
    }
    if (Option.isNone(threads)) return UNCHECKED;
    const shell = yield* threads.value.getThreadShell(row.threadId);
    return shell === null || shell === undefined || shell.deletedAt
      ? "That thread no longer exists. Decline this request."
      : undefined;
  });
  const check = (row: PersonRequest) =>
    cannotApply(row).pipe(Effect.orElseSucceed(() => UNCHECKED));
  return {
    [CROSS_WORKSPACE_WS_METHODS.list]: Effect.fn("Banneret.peerGrantsList")(
      function* () {
        // Policy can turn grants on for one thread or link alone, so each row is asked about itself.
        const governed = yield* hasWorkspacePolicy;
        const live = governed ? yield* requests.liveLinkIds : new Set<string>();
        // A row on an ended link gives no access, so it is neither listed nor counted.
        const open = governed
          ? yield* Effect.filter(
              (yield* requests.ready.pipe(Effect.andThen(requests.pending()))).filter(
                ({ linkId }) => linkId === null || live.has(linkId),
              ),
              grantsOnFor,
            )
          : [];
        const inspected = governed
          ? yield* grants.ready.pipe(Effect.andThen(grants.inspect))
          : { links: [], unconfirmed: [] };
        const rows = yield* Effect.filter(
          inspected.links.filter(({ linkId }) => live.has(linkId)),
          grantsOnFor,
        );
        // Rows no signature vouches for give no access, and stay listed so a person can remove them.
        const unconfirmed = yield* Effect.filter(
          inspected.unconfirmed.filter(({ linkId }) => linkId === null || live.has(linkId)),
          grantsOnFor,
        );
        const grantsEnabled =
          (yield* anyWorkspacePolicy("crossWorkspaceGrants")) ||
          open.length > 0 ||
          rows.length > 0 ||
          unconfirmed.length > 0;
        // What a grant or a request names is the person's to read: another session learns only how many wait.
        if (!(yield* personSession))
          return {
            grantsEnabled,
            person: false,
            grants: [],
            requests: [],
            incoming: [],
            waiting: open.length,
          };
        if (governed)
          yield* requests
            .pruneEndedLinks(stateDir)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not delete the grants of ended links.", cause),
              ),
            );
        const linked = yield* sessions.labels(rows.map((row) => row.linkId));
        const names = yield* environmentNames;
        const labels = yield* labelsFor(
          rows
            .filter((row) => !row.title?.trim())
            .map((row) => ({
              ...row,
              ...labelTarget(linked.get(row.linkId)),
            })),
        );
        const requestRows = yield* described(open);
        const incoming = yield* sessions.all;
        const listed = rows.map((row): BanneretPeerGrant => {
          const session = linked.get(row.linkId);
          const environmentId = session?.environmentId ?? null;
          const saved = labels.get(`${row.linkId}/${row.threadId}`);
          const title = row.title?.trim() ? row.title : (saved?.title ?? null);
          return {
            ...row,
            title: title?.trim() ? title : null,
            linkLabel: session?.label ?? null,
            environmentId,
            environmentLabel:
              (environmentId === null ? undefined : names.get(environmentId)) ??
              saved?.host ??
              null,
          };
        });
        return {
          grantsEnabled,
          person: true,
          grants: listed,
          requests: requestRows,
          incoming,
          waiting: requestRows.length,
          ...(unconfirmed.length === 0 ? {} : { unconfirmed }),
        };
      },
      Effect.mapError(failed("Could not read the cross-workspace grants.")),
    ),
    [CROSS_WORKSPACE_WS_METHODS.act]: Effect.fn("Banneret.peerGrantAct")(function* (
      input: BanneretPeerGrantAct,
    ) {
      if (input.kind !== "revoke" && !(yield* grantsOnFor(input))) return null;
      if (!(yield* personSession))
        return yield* new BanneretCrossWorkspaceError({
          message: "Only a person can do this, from the Hub on their device.",
        });
      if (input.kind === "revoke") {
        const request = yield* requests.ready.pipe(
          Effect.andThen(requests.askFromCli("revoke", input.threadId, input.linkId, "app")),
          Effect.mapError(failed("Could not revoke the grant.")),
        );
        if (request.revocation === "pending")
          return yield* new BanneretCrossWorkspaceError({
            message:
              "Access was removed locally. The grant authority has yet to record the revocation.",
          });
        return null;
      }
      yield* requests.ready.pipe(Effect.mapError(failed("Could not read the requests.")));
      const decided = yield* requests
        .decide(
          input.id,
          input.decision,
          { action: input.action, threadId: input.threadId, linkId: input.linkId },
          (request) =>
            Effect.gen(function* () {
              const refusal = yield* check(request);
              if (refusal !== undefined) return refusal;
              return (yield* personSession)
                ? undefined
                : "Only a confirmed device can approve this.";
            }),
          input.proof,
        )
        .pipe(Effect.mapError(failed("Could not record that answer.")));
      if (decided === undefined)
        return yield* new BanneretCrossWorkspaceError({ message: "That request is gone." });
      return decided.refusal === undefined
        ? { state: decided.state }
        : { state: decided.state, refusal: decided.refusal };
    }),
  };
});

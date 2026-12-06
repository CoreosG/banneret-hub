// Banneret Hub: cross-workspace grants for threads calling through a peer link. A linked peer
// reaches a thread by ID outside the threads its own link started only with a grant here, at any
// access. A grant names the link session a person here approved and the thread calling through it;
// the environment a link says it comes from is only a label (peerLinkEnvironment.ts).
import {
  BanneretCrossWorkspaceError,
  type BanneretPeerGrant,
  type BanneretPeerGrantRevokeInput,
  CROSS_WORKSPACE_WS_METHODS,
  type OrchestrationV2ThreadShell as ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { linkSessions } from "./peerLinkEnvironment.ts";

/** What a linked peer did with a thread it named by ID. */
export type PeerReachOp = "read" | "send" | "wait" | "interrupt" | "command";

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
 * itself needs no grant. A grant that cannot be read grants nothing.
 */
export const makePeerReach = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  return Effect.fn("Banneret.peerReach")(function* (
    link: McpClientCaller,
    target: ThreadShell,
    op: PeerReachOp,
    targetWorkspace: Effect.Effect<string | null>,
  ) {
    if (target.linkOrigin?.sessionId === link.sessionId) return true;
    const sender = link.senderThread;
    const fields = peerReachFields(link, target, op, yield* targetWorkspace);
    if (sender === undefined) {
      yield* Effect.logInfo("Denied cross-workspace access", fields);
      return false;
    }
    const lookup = yield* grants.hasLink(link.sessionId, sender.threadId).pipe(Effect.result);
    if (lookup._tag === "Failure") {
      yield* Effect.logWarning("Denied cross-workspace access: the grants could not be read", {
        ...fields,
        cause: lookup.failure,
      });
      return false;
    }
    if (!lookup.success) {
      yield* Effect.logInfo("Denied cross-workspace access", fields);
      return false;
    }
    yield* Effect.logInfo("Granted cross-workspace access", fields);
    yield* grants.noteLinkTitle(link.sessionId, sender.threadId, sender.title).pipe(Effect.ignore);
    return true;
  });
});

const failed = (message: string) => () => new BanneretCrossWorkspaceError({ message });

/**
 * Settings reads and revokes linked threads' grants. Granting stays in the CLI. `personSession`:
 * whether the calling session is a person's at a device; only a person revokes.
 */
export const crossWorkspaceRpcHandlers = Effect.fn("Banneret.crossWorkspaceRpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const grants = yield* crossWorkspaceGrants;
  const sessions = yield* linkSessions;
  const links = yield* Effect.serviceOption(PeerLinks);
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
  return {
    [CROSS_WORKSPACE_WS_METHODS.list]: Effect.fn("Banneret.peerGrantsList")(
      function* () {
        yield* grants.ready;
        const rows = yield* grants.listLinks;
        const linked = yield* sessions.labels(rows.map((row) => row.linkId));
        const names = yield* environmentNames;
        return rows.map((row): BanneretPeerGrant => {
          const session = linked.get(row.linkId);
          const environmentId = session?.environmentId ?? null;
          return {
            ...row,
            linkLabel: session?.label ?? null,
            environmentId,
            environmentLabel: environmentId === null ? null : (names.get(environmentId) ?? null),
          };
        });
      },
      Effect.mapError(failed("Could not read the cross-workspace grants.")),
    ),
    [CROSS_WORKSPACE_WS_METHODS.revoke]: Effect.fn("Banneret.peerGrantRevoke")(function* (
      input: BanneretPeerGrantRevokeInput,
    ) {
      if (!(yield* personSession))
        return yield* new BanneretCrossWorkspaceError({
          message: "Only a person can revoke a grant, from the Hub on their device.",
        });
      yield* grants.ready.pipe(
        Effect.andThen(grants.revoke(input.threadId, input.linkId)),
        Effect.mapError(failed("Could not revoke the grant.")),
      );
    }),
  };
});

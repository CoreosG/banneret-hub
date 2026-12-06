// Banneret Hub: cross-workspace grants for linked environments' threads. A linked peer reaches a
// thread by ID outside the threads its own link started only with a grant here, at any access.
// Grants match the environment the link was established from (peerLinkEnvironment.ts).
import {
  BanneretCrossWorkspaceError,
  type BanneretPeerGrant,
  type BanneretPeerGrantRevokeInput,
  CROSS_WORKSPACE_WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ThreadShell as ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { peerLinkEnvironments } from "./peerLinkEnvironment.ts";

/** What a linked peer did with a thread it named by ID. */
export type PeerReachOp = "read" | "send" | "wait" | "interrupt" | "command";

/**
 * Whether `link` may reach `target`, which the caller named by ID. A thread the link started
 * itself needs no grant. A request whose sender header names another environment than the one
 * its link was established from reaches nothing.
 */
export const makePeerReach = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  const environments = yield* peerLinkEnvironments;
  const unreadable = (what: string) => (cause: unknown) =>
    Effect.logWarning(`Could not read ${what}.`, cause).pipe(Effect.as(undefined));
  // A session paired before links were bound at pairing binds to the first environment it names.
  const bindOnFirstUse = Effect.fn("Banneret.bindLinkOnFirstUse")(
    function* (sessionId: string, environmentId: EnvironmentId) {
      if (yield* environments.bindOnFirstUse(sessionId, environmentId)) {
        yield* Effect.logInfo(`Bound link to environment ${environmentId}`, { session: sessionId });
      }
      return yield* environments.of(sessionId);
    },
    Effect.catch(unreadable("a peer link's environment")),
  );
  return Effect.fn("Banneret.peerReach")(function* (
    link: McpClientCaller,
    target: ThreadShell,
    op: PeerReachOp,
    targetWorkspace: Effect.Effect<string | null>,
  ) {
    const sender = link.senderThread;
    const recorded = yield* environments
      .of(link.sessionId)
      .pipe(Effect.catch(unreadable("a peer link's environment")));
    const bound =
      recorded !== undefined || sender === undefined
        ? recorded
        : yield* bindOnFirstUse(link.sessionId, sender.environmentId);
    if (sender !== undefined && bound !== undefined && sender.environmentId !== bound) {
      yield* Effect.logWarning("Refused a linked request naming another environment", {
        linkEnvironment: bound,
        claimedEnvironment: sender.environmentId,
        targetThread: target.id,
        op,
      });
      return false;
    }
    if (target.linkOrigin?.sessionId === link.sessionId) return true;
    const granted =
      sender !== undefined &&
      bound !== undefined &&
      (yield* grants
        .hasPeer(bound, sender.threadId)
        .pipe(Effect.catch(unreadable("cross-workspace grants")))) === true;
    const fields = {
      callerEnvironment: bound ?? null,
      callerThread: sender?.threadId ?? null,
      targetThread: target.id,
      targetWorkspace: yield* targetWorkspace,
      op,
    };
    if (!granted) {
      yield* Effect.logInfo("Denied cross-workspace access", fields);
      return false;
    }
    yield* Effect.logInfo("Granted cross-workspace access", fields);
    yield* grants.notePeerTitle(bound, sender.threadId, sender.title).pipe(Effect.ignore);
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
  const links = yield* Effect.serviceOption(PeerLinks);
  const labels = Option.match(links, {
    onNone: () => Effect.succeed(new Map<string, string>()),
    onSome: (peers) =>
      peers.names.pipe(
        Effect.map((names) => new Map(names.map((name) => [name.environmentId, name.label]))),
        Effect.orElseSucceed(() => new Map<string, string>()),
      ),
  });
  return {
    [CROSS_WORKSPACE_WS_METHODS.list]: Effect.fn("Banneret.peerGrantsList")(
      function* () {
        yield* grants.ready;
        const rows = yield* grants.listPeers;
        const names = yield* labels;
        return rows.map((row): BanneretPeerGrant => ({
          ...row,
          environmentLabel: names.get(row.environmentId) ?? null,
        }));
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
        Effect.andThen(grants.revoke(input.threadId, input.environmentId)),
        Effect.mapError(failed("Could not revoke the grant.")),
      );
    }),
  };
});

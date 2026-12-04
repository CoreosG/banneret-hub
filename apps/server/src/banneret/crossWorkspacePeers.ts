// Banneret Hub: cross-workspace grants for linked environments' threads. A linked peer's direct
// thread ID outside the threads its own link started will need a grant here. This release only
// logs what that rule would decide, so operators can confirm their grants before it is enforced.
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

/** What a linked peer did with a thread it named by ID. */
export type PeerReachOp = "read" | "send" | "wait" | "interrupt" | "command";

/**
 * Logs whether the coming rule would let `link` reach `target`. Behaviour does not change: the
 * caller already passed today's check. A thread the link started itself needs no grant.
 */
export const makePeerReachAudit = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  return Effect.fn("Banneret.peerReachAudit")(function* (
    link: McpClientCaller,
    target: ThreadShell,
    op: PeerReachOp,
    targetWorkspace: Effect.Effect<string | null>,
  ) {
    if (target.linkOrigin?.sessionId === link.sessionId) return;
    const sender = link.senderThread;
    const granted =
      sender === undefined
        ? false
        : yield* grants
            .hasPeer(sender.environmentId, sender.threadId)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not read cross-workspace grants.", cause).pipe(
                  Effect.as(false),
                ),
              ),
            );
    const fields = {
      callerEnvironment: sender?.environmentId ?? null,
      callerThread: sender?.threadId ?? null,
      targetThread: target.id,
      targetWorkspace: yield* targetWorkspace,
      op,
    };
    if (!granted) return yield* Effect.logInfo("Would deny cross-workspace access", fields);
    yield* Effect.logInfo("Granted cross-workspace access", fields);
    if (sender !== undefined)
      yield* grants
        .notePeerTitle(sender.environmentId, sender.threadId, sender.title)
        .pipe(Effect.ignore);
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

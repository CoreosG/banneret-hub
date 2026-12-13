// The Hub stores proposals and display rows in its own SQLite database. Only the companion,
// running under a separate account, owns the device pins and the current approval revision.
// oxlint-disable effecttsgo/node-builtin-import -- the companion is reached through a Unix socket.
import * as NodeHttp from "node:http";
import type { ApprovalChallenge, SignedCrossWorkspaceApproval, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface GrantTarget {
  readonly threadId: ThreadId;
  readonly linkId: string | null;
}
export type SignedGrant = SignedCrossWorkspaceApproval;
export interface GrantRevocation extends GrantTarget {
  readonly id: string;
}
interface AuthorityRevocation extends GrantRevocation {
  /** The grant the Hub held, if any. Without one the revoke still fences everything signed before it. */
  readonly grant?: SignedGrant | undefined;
}
interface GrantChallenge extends ApprovalChallenge {
  readonly canRestore: boolean;
}
interface GrantAuthorityService {
  /** Whether this Hub is set up with an authority at all, reachable or not. */
  readonly configured: boolean;
  readonly challenge: (
    target: GrantTarget,
    revocationId?: string,
  ) => Effect.Effect<GrantChallenge | undefined>;
  readonly verify: (grant: SignedGrant) => Effect.Effect<boolean>;
  readonly apply: (grant: SignedGrant) => Effect.Effect<boolean>;
  readonly revoke: (
    request: AuthorityRevocation,
  ) => Effect.Effect<{ removed: boolean } | undefined>;
  /** Whether it recorded a signed answer to this request. `undefined`: it could not say. */
  readonly recorded: (request: GrantRevocation) => Effect.Effect<boolean | undefined>;
}

export const connectGrantAuthority = (socketPath: string | undefined): GrantAuthorityService => {
  function request(action: string, input: object): Effect.Effect<unknown> {
    if (!socketPath) return Effect.undefined;
    const body = JSON.stringify(input);
    return Effect.callback((resume) => {
      const req = NodeHttp.request(
        {
          socketPath,
          path: "/" + action,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (res) => {
          let response = "";
          res
            .setEncoding("utf8")
            .on("data", (chunk: string) => {
              response += chunk;
              if (response.length > 1024) req.destroy();
            })
            .on("end", () => {
              try {
                resume(Effect.succeed(res.statusCode === 200 ? JSON.parse(response) : undefined));
              } catch {
                resume(Effect.undefined);
              }
            })
            .on("error", () => resume(Effect.undefined));
        },
      );
      req.on("error", () => resume(Effect.undefined));
      req.end(body);
      return Effect.sync(() => {
        req.destroy();
      });
    }).pipe(Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.undefined }));
  }
  return {
    configured: !!socketPath,
    challenge: ({ threadId, linkId }, revocationId) =>
      request("challenge", { threadId, linkId, revocationId }).pipe(
        Effect.map((value) => {
          if (
            !value ||
            typeof value !== "object" ||
            !("authority" in value) ||
            typeof value.authority !== "string" ||
            !("revision" in value) ||
            typeof value.revision !== "number" ||
            !Number.isSafeInteger(value.revision)
          )
            return undefined;
          return {
            authority: value.authority,
            revision: value.revision,
            canRestore: "canRestore" in value && value.canRestore === true,
          };
        }),
      ),
    verify: (grant) => request("verify", grant).pipe(Effect.map((value) => value === true)),
    apply: (grant) => request("apply", grant).pipe(Effect.map((value) => value === true)),
    revoke: ({ id, threadId, linkId, grant }) =>
      request("revoke", grant ? { id, grant } : { id, threadId, linkId }).pipe(
        Effect.map((value) =>
          value &&
          typeof value === "object" &&
          "authority" in value &&
          typeof value.authority === "string" &&
          // Another Hub's authority never answers for a grant this one signed.
          (!grant || value.authority === grant.approval.authority) &&
          "id" in value &&
          value.id === id &&
          "removed" in value &&
          typeof value.removed === "boolean"
            ? { removed: value.removed }
            : undefined,
        ),
      ),
    recorded: ({ id, threadId, linkId }) =>
      request("receipt", { id, threadId, linkId }).pipe(
        Effect.map((value) =>
          value &&
          typeof value === "object" &&
          "id" in value &&
          value.id === id &&
          "recorded" in value &&
          typeof value.recorded === "boolean"
            ? value.recorded
            : undefined,
        ),
      ),
  };
};

export const GrantAuthority = Context.Reference<GrantAuthorityService>("banneret/GrantAuthority", {
  defaultValue: () => connectGrantAuthority(process.env.BANNERET_GRANT_AUTHORITY_SOCKET),
});

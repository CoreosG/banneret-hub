// The Hub stores proposals and display rows in its own SQLite database. Only the companion,
// running under a separate account, owns the device pins and the current approval revision.
// @effect-diagnostics nodeBuiltinImport:off - the companion is reached through a Unix socket.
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
interface GrantAuthorityService {
  readonly challenge: (target: GrantTarget) => Effect.Effect<ApprovalChallenge | undefined>;
  readonly verify: (grant: SignedGrant) => Effect.Effect<boolean>;
  readonly apply: (grant: SignedGrant) => Effect.Effect<boolean>;
  readonly revoke: (target: GrantRevocation) => Effect.Effect<boolean>;
}

export const connectGrantAuthority = (socketPath: string | undefined): GrantAuthorityService => {
  function request(action: string, input: GrantTarget | SignedGrant): Effect.Effect<unknown> {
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
    challenge: ({ threadId, linkId }) =>
      request("challenge", { threadId, linkId }).pipe(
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
          return { authority: value.authority, revision: value.revision };
        }),
      ),
    verify: (grant) => request("verify", grant).pipe(Effect.map((value) => value === true)),
    apply: (grant) => request("apply", grant).pipe(Effect.map((value) => value === true)),
    revoke: (target) => request("revoke", target).pipe(Effect.map((value) => value === true)),
  };
};

export const GrantAuthority = Context.Reference<GrantAuthorityService>("banneret/GrantAuthority", {
  defaultValue: () => connectGrantAuthority(process.env.BANNERET_GRANT_AUTHORITY_SOCKET),
});

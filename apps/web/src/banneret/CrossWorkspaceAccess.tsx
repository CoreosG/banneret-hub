// Banneret Hub: Settings → Environments lists the threads, calling through a peer link, that this
// machine lets reach its threads by id in every workspace, each with Revoke. Only the CLI grants.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type BanneretPeerGrant,
  CROSS_WORKSPACE_WS_METHODS,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useEffect, useState } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../components/settings/itemRows";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";

const peerGrantCommands = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grants",
    tag: CROSS_WORKSPACE_WS_METHODS.list,
  }),
  revoke: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grant-revoke",
    tag: CROSS_WORKSPACE_WS_METHODS.revoke,
  }),
};

const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : fallback;
};

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "ready"; readonly grants: ReadonlyArray<BanneretPeerGrant> };

export function CrossWorkspaceAccess() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <PeerGrantsSection environmentId={environmentId} />;
}

export function PeerGrantsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const canRevoke = useAtomValue(peerGrantCommands.revoke.permissionAtom(environmentId));
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [revoking, setRevoking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine for its grants
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    void runAtomCommand(appAtomRegistry, peerGrantCommands.list, { environmentId, input: {} }).then(
      (reply) => {
        if (!current) return;
        setLoaded(
          reply._tag === "Success"
            ? { kind: "ready", grants: reply.value }
            : { kind: "failed", message: failure(reply.cause, "Could not load the grants.") },
        );
      },
    );
    return () => {
      current = false;
    };
  }, [canRead, environmentId]);
  if (!canRead) return null;

  const revoke = async (grant: BanneretPeerGrant) => {
    const key = `${grant.linkId}/${grant.threadId}`;
    setRevoking(key);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.revoke, {
      environmentId,
      input: { linkId: grant.linkId, threadId: grant.threadId },
    });
    setRevoking(null);
    if (reply._tag !== "Success") {
      setProblem(failure(reply.cause, "Could not revoke the grant."));
      return;
    }
    setLoaded((previous) =>
      previous.kind === "ready"
        ? {
            kind: "ready",
            grants: previous.grants.filter((row) => `${row.linkId}/${row.threadId}` !== key),
          }
        : previous,
    );
  };

  return (
    <SettingsSection id="cross-workspace-access" title="Cross-workspace access">
      {loaded.kind === "loading" ? (
        <SettingsRow title="Loading grants…" role="status" />
      ) : loaded.kind === "failed" ? (
        <SettingsRow title="Could not load grants" description={loaded.message} />
      ) : loaded.grants.length === 0 ? (
        <SettingsRow
          title="No thread on another machine has cross-workspace access here"
          description="Grant one with: t3 thread cross-workspace grant --from <environment> <thread>. Without one, a linked thread reaches only its own link's work."
        />
      ) : (
        loaded.grants.map((grant) => {
          const key = `${grant.linkId}/${grant.threadId}`;
          return (
            <div key={key} className={ITEM_ROW_CLASSNAME}>
              <div className={ITEM_ROW_INNER_CLASSNAME}>
                <div className="min-w-0 flex-1 space-y-1">
                  <h3 className="truncate text-sm font-medium text-foreground">
                    {grant.title ?? grant.threadId}
                  </h3>
                  <p className="truncate text-xs text-muted-foreground">
                    {[
                      grant.linkLabel ?? "Ended link",
                      grant.environmentLabel ?? grant.environmentId,
                      `link ${grant.linkId}`,
                      grant.title && grant.threadId,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {canRevoke ? (
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={revoking !== null}
                      onClick={() => void revoke(grant)}
                    >
                      {revoking === key ? "Revoking…" : "Revoke"}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })
      )}
      {problem === null ? null : (
        <SettingsRow title="Could not revoke" description={problem} role="alert" />
      )}
    </SettingsSection>
  );
}

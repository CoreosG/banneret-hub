// Banneret Hub: Settings → Environments lists the threads, calling through a peer link, that this
// machine lets reach its threads by id in every workspace, each with Revoke. The CLI only asks to grant
// or revoke; each ask shows here as "Waiting for you", and a person's Confirm or Decline answers it.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type BanneretPeerGrant,
  type BanneretPeerGrantList,
  type BanneretPersonRequest,
  CROSS_WORKSPACE_WS_METHODS,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { type ReactNode, useEffect, useState } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../components/settings/itemRows";
import { formatAccessTimestamp } from "../components/settings/ConnectionsSettings.logic";
import type { FleetEnvironmentNode } from "../components/settings/environmentsMap.logic";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { copyGrantDeviceKey, signWorkspaceApproval } from "./grantSigningKey";
import { useFirstDeviceStatus } from "./firstDeviceStatus";

const peerGrantCommands = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grants",
    tag: CROSS_WORKSPACE_WS_METHODS.list,
  }),
  act: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:banneret:peer-grant-act",
    tag: CROSS_WORKSPACE_WS_METHODS.act,
  }),
};

const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : fallback;
};

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | ({ readonly kind: "ready" } & BanneretPeerGrantList);

const ask = async (environmentId: EnvironmentId): Promise<Loaded> => {
  const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.list, {
    environmentId,
    input: {},
  });
  return reply._tag === "Success"
    ? { kind: "ready", ...reply.value }
    : { kind: "failed", message: failure(reply.cause, "Could not load the grants.") };
};

export function FleetLinksSkeleton({ className = "" }: { readonly className?: string }) {
  return (
    <span role="status" aria-label="Reading links" className={`block ${className}`}>
      <span className="block h-4" aria-hidden>
        <span className="block h-2 w-14 translate-y-1 rounded bg-muted-foreground/15" />
      </span>
    </span>
  );
}

export function FleetLinkStatus({
  node,
  text,
  detail = false,
}: {
  readonly node: FleetEnvironmentNode;
  readonly text: string | null;
  readonly detail?: boolean;
}) {
  if (node.phase === "connected" && node.outgoing === "loading") return <FleetLinksSkeleton />;
  return detail && text ? <p className="max-w-2xl text-muted-foreground">{text}</p> : text;
}

export function IncomingLinks({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const confirmation = useFirstDeviceStatus(environmentId);
  const confirmationKey =
    confirmation && `${confirmation.confirmedAt}/${confirmation.confirmationRevision ?? ""}`;
  const [snapshot, setSnapshot] = useState<{
    readonly environmentId: EnvironmentId;
    readonly confirmationKey: typeof confirmationKey;
    readonly value: Loaded;
  } | null>(null);
  const loaded: Loaded =
    snapshot?.environmentId === environmentId && snapshot.confirmationKey === confirmationKey
      ? snapshot.value
      : { kind: "loading" };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read actual incoming sessions on the selected machine
  useEffect(() => {
    if (!canRead) return;
    let active = true;
    void ask(environmentId).then((next) => {
      if (active) setSnapshot({ environmentId, confirmationKey, value: next });
    });
    return () => {
      active = false;
    };
  }, [canRead, environmentId, confirmationKey]);

  if (!canRead) return children;
  if (loaded.kind === "loading") return <FleetLinksSkeleton />;
  if (loaded.kind === "failed")
    return <p className="text-muted-foreground">Could not read incoming links.</p>;
  if (!loaded.person)
    return (
      <>
        {children}
        <p className="text-muted-foreground">Confirm this device to see incoming links.</p>
      </>
    );
  if (loaded.incoming.length === 0)
    return <p className="text-muted-foreground">No incoming links.</p>;
  return (
    <section className="space-y-1">
      <h4 className="font-medium text-foreground">Incoming links</h4>
      {loaded.grantsEnabled !== false ? (
        <p className="text-muted-foreground">
          A cross-workspace grant here applies to an incoming link and one thread calling through
          it.
        </p>
      ) : null}
      <ul className="max-h-48 divide-y divide-border/60 overflow-y-auto">
        {loaded.incoming.map((link) => (
          <li
            key={link.linkId}
            className="flex flex-wrap justify-between gap-x-3 py-1.5 [overflow-wrap:anywhere]"
          >
            <span>{link.label ?? "Unnamed link"}</span>
            <span className="text-muted-foreground">
              Paired {formatAccessTimestamp(link.pairedAt, timestampFormat)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How often the open section reads the machine's grants and requests again. */
const GRANTS_REREAD_MS = 15_000;

const requestTitle = (request: BanneretPersonRequest) =>
  `${request.action === "grant" ? "Give" : "Take away"} cross-workspace access: ${
    request.threadTitle ?? request.threadId
  }`;
const requestDetail = (request: BanneretPersonRequest) =>
  request.environmentLabel ??
  request.linkLabel ??
  (request.linkId === null ? "This machine" : "Host unavailable");

export function CrossWorkspaceAccess() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <PeerGrantsSection environmentId={environmentId} />;
}

export function PeerGrantsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const confirmation = useFirstDeviceStatus(environmentId);
  const confirmationKey =
    confirmation && `${confirmation.confirmedAt}/${confirmation.confirmationRevision ?? ""}`;
  const canRead = useAtomValue(peerGrantCommands.list.permissionAtom(environmentId));
  const canAct = useAtomValue(peerGrantCommands.act.permissionAtom(environmentId));
  const [loadedSnapshot, setLoadedSnapshot] = useState<{
    environmentId: EnvironmentId;
    confirmationKey: typeof confirmationKey;
    value: Loaded;
  } | null>(null);
  const loaded: Loaded =
    loadedSnapshot?.environmentId === environmentId &&
    loadedSnapshot.confirmationKey === confirmationKey
      ? loadedSnapshot.value
      : { kind: "loading" };
  const [revoking, setRevoking] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine for its grants; a request made from a terminal meanwhile shows when the window is back in focus, or within a short while
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const read = () =>
      void ask(environmentId).then((next) => {
        if (current) setLoadedSnapshot({ environmentId, confirmationKey, value: next });
      });
    read();
    const timer = setInterval(read, GRANTS_REREAD_MS);
    window.addEventListener("focus", read);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [canRead, environmentId, confirmationKey]);
  // Hidden until the machine says grants are on, so a machine without them never flashes it.
  const answered =
    loadedSnapshot?.environmentId === environmentId ? loadedSnapshot.value : undefined;
  if (!canRead || !answered || (answered.kind === "ready" && answered.grantsEnabled === false))
    return null;

  const revoke = async (grant: BanneretPeerGrant) => {
    const key = `${grant.linkId}/${grant.threadId}`;
    setRevoking(key);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.act, {
      environmentId,
      input: { kind: "revoke", linkId: grant.linkId, threadId: grant.threadId },
    });
    setRevoking(null);
    if (reply._tag !== "Success") setProblem(failure(reply.cause, "Could not revoke the grant."));
    setLoadedSnapshot({ environmentId, confirmationKey, value: await ask(environmentId) });
  };

  const decide = async (
    request: BanneretPersonRequest,
    decision: "confirm" | "decline" | "restore",
  ) => {
    setDeciding(request.id);
    setProblem(null);
    const proof = await (decision === "decline"
      ? Promise.resolve(undefined)
      : signWorkspaceApproval(request, decision).catch((error: unknown) => {
          setProblem(error instanceof Error ? error.message : "Could not sign the approval.");
          return null;
        }));
    if (proof === null) {
      setDeciding(null);
      return;
    }
    const reply = await runAtomCommand(appAtomRegistry, peerGrantCommands.act, {
      environmentId,
      // What was on screen, so the server answers only a request that is exactly this.
      input: {
        kind: "decide",
        id: request.id,
        decision,
        action: request.action,
        threadId: request.threadId,
        linkId: request.linkId,
        ...(proof === undefined ? {} : { proof }),
      },
    });
    setDeciding(null);
    if (reply._tag !== "Success") setProblem(failure(reply.cause, "Could not record that answer."));
    else if (reply.value?.refusal) setProblem(reply.value.refusal);
    setLoadedSnapshot({ environmentId, confirmationKey, value: await ask(environmentId) });
  };

  return (
    <SettingsSection id="cross-workspace-access" title="Cross-workspace access">
      {loaded.kind === "ready" && loaded.person && canAct ? (
        <SettingsRow
          title="Device approval key"
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void copyGrantDeviceKey().catch(() =>
                  setProblem("Could not copy the device approval key."),
                )
              }
            >
              Copy public key
            </Button>
          }
        />
      ) : null}
      {loaded.kind === "ready"
        ? loaded.unconfirmed?.map((row) => (
            <SettingsRow
              key={JSON.stringify([row.linkId, row.threadId])}
              title="Unconfirmed"
              description={[row.threadId, row.linkId].filter(Boolean).join(" · ")}
            />
          ))
        : null}
      {loaded.kind === "ready" && loaded.requests.length > 0
        ? loaded.requests.map((request) => (
            <div key={request.id} className={ITEM_ROW_CLASSNAME} data-testid="person-request">
              <div className={ITEM_ROW_INNER_CLASSNAME}>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-xs font-medium text-warning">
                    {request.action === "revoke"
                      ? `${request.appRevoke ? "Revoked" : "Revoked from the CLI"} · ${request.canRestore ? "confirm or restore" : "confirm"}`
                      : "Waiting for you"}
                  </p>
                  <h3 className="truncate text-sm font-medium text-foreground">
                    {requestTitle(request)}
                  </h3>
                  <p className="truncate text-xs text-muted-foreground">{requestDetail(request)}</p>
                </div>
                {canAct ? (
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    <Button
                      size="xs"
                      disabled={deciding !== null}
                      onClick={() => void decide(request, "confirm")}
                    >
                      {deciding === request.id ? "Working…" : "Confirm"}
                    </Button>
                    {request.action === "grant" || request.canRestore ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={deciding !== null}
                        onClick={() =>
                          void decide(request, request.action === "revoke" ? "restore" : "decline")
                        }
                      >
                        {request.action === "revoke" ? "Restore" : "Decline"}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ))
        : null}
      {loaded.kind === "ready" && !loaded.person ? (
        <SettingsRow
          title={
            loaded.waiting === 0
              ? "Only a person's confirmed device can see these"
              : `${loaded.waiting} request${loaded.waiting === 1 ? "" : "s"} waiting for the person`
          }
          description="Grants, requests and the names they carry show on a device the person has confirmed in Settings."
        />
      ) : null}
      {loaded.kind === "loading" ? (
        <SettingsRow title="Loading grants…" role="status" />
      ) : loaded.kind === "failed" ? (
        <SettingsRow title="Could not load grants" description={loaded.message} />
      ) : !loaded.person ? null : loaded.grants.length === 0 ? (
        <SettingsRow
          title="No thread on another machine has cross-workspace access here"
          description="Ask for one with: t3 thread cross-workspace grant --link <session> <thread>, then confirm it here. Without one, a linked thread reaches only its own link's work."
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
                    {grant.environmentLabel ?? grant.linkLabel ?? "Host unavailable"}
                  </p>
                </div>
                {canAct ? (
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
        <SettingsRow title="Could not finish" description={problem} role="alert" />
      )}
    </SettingsSection>
  );
}

// Banneret Hub: Settings → Banneret on a device nobody has confirmed, which gets nothing a company
// workspace owns until it is (docs/hub/map/safety.md#safeguards).
import { DEFAULT_WORKSPACE_LABEL, type EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Empty } from "../components/ui/empty";
import { useFirstDeviceStatus } from "./firstDeviceStatus";
import { askDevices } from "./PairedDevices";
import { useWorkspaces } from "./workspacesStore";

/** Where a company thread would be, on a device that may not open it yet. */
export function ConfirmThisDeviceForThread({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  // The refusal names no workspace: with one company it can only be that one.
  const companies = useWorkspaces().filter((workspace) => workspace.kind === "enterprise");
  const only = companies.length === 1 ? companies[0] : undefined;
  return (
    <Empty className="flex-1">
      <ConfirmThisDevice environmentId={environmentId} workspace={only?.name ?? "your company"} />
    </Empty>
  );
}

export function ConfirmThisDevice({
  environmentId,
  workspace,
  machineLabel,
}: {
  readonly machineLabel?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly workspace: string;
}) {
  const status = useFirstDeviceStatus(environmentId);
  const challenge = status?.challenge;
  const [loaded, setLoaded] = useState<{ challenge: string; code: string | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read this device's code while its challenge is open
  useEffect(() => {
    if (!challenge) return;
    let active = true;
    void askDevices(environmentId, { action: "list" }).then((reply) => {
      if (active) setLoaded({ challenge, code: reply?.firstDeviceCode ?? null });
    });
    return () => {
      active = false;
    };
  }, [challenge, environmentId]);
  if (!status?.unconfirmed) return null;
  const code = challenge && loaded?.challenge === challenge ? loaded.code : null;
  return (
    <div role="status" className="rounded-lg border px-3 py-3 text-sm">
      <p>Confirm this device to open {workspace}</p>
      {machineLabel ? <p className="wrap-anywhere text-xs">Machine · {machineLabel}</p> : null}
      <p className="mt-0.5 text-xs text-muted-foreground">
        {code ? (
          <>
            Enter <code className="font-mono font-semibold text-foreground">{code}</code> in the
            terminal that asked for it.
          </>
        ) : (
          "On a device you already use, open Settings → Sharing & access and confirm this device."
        )}{" "}
        You can use {DEFAULT_WORKSPACE_LABEL} without a code.
      </p>
    </div>
  );
}

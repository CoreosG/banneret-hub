// Banneret Hub: Settings → Access lists the devices paired with a link or T3 Connect that do not count as the
// person's yet, each with Confirm (from a device that does) and Revoke. Until confirmed, a device cannot
// approve or change settings. The server decides what counts; this only shows it.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
  type PersonDeviceRequest,
  type PersonDeviceStates,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useEffect, useState } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../components/settings/itemRows";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";
import { useAccessEnvironment } from "../components/settings/useAccessEnvironment";
import { namedClipboardTarget, useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { FIRST_DEVICE_COMMAND, useFirstDeviceStatus } from "./firstDeviceStatus";
import { PeerGrantsSection } from "./CrossWorkspaceAccess";

const deviceTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const devices = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:person-devices",
  tag: PERSON_DEVICE_WS_METHOD,
});

/** The machine's answer, or null when it could not be asked. */
export async function askDevices(
  environmentId: EnvironmentId,
  input: PersonDeviceRequest,
): Promise<PersonDeviceStates | null> {
  const reply = await runAtomCommand(appAtomRegistry, devices, { environmentId, input });
  return reply._tag === "Success" ? reply.value : null;
}

const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message !== "" ? error.message : fallback;
};

/** The Access page's list of devices to confirm, for the environment the page shows. */
export function PairedDevices({ environmentId }: { readonly environmentId: EnvironmentId | null }) {
  return environmentId === null ? null : (
    <PairedDevicesSection key={environmentId} environmentId={environmentId} />
  );
}

export function AccessDevices({
  environmentId,
  primary,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly primary: EnvironmentId | null;
}) {
  return (
    <>
      <PairedDevices environmentId={environmentId} />
      {environmentId !== null && environmentId !== primary ? (
        <PeerGrantsSection key={environmentId} environmentId={environmentId} />
      ) : null}
    </>
  );
}

export function PairedDevicesSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canRead = useAtomValue(devices.permissionAtom(environmentId));
  const status = useFirstDeviceStatus(environmentId);
  const { label } = useAccessEnvironment(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("confirm-first command"),
  });
  const [states, setStates] = useState<PersonDeviceStates | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine which devices count
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    void askDevices(environmentId, { action: "list" }).then((reply) => {
      if (current)
        setStates(
          reply && status?.challenge === null ? { ...reply, firstDeviceCode: null } : reply,
        );
    });
    return () => {
      current = false;
    };
  }, [canRead, environmentId, status]);
  const waiting = states?.devices.filter((device) => device.confirmable) ?? [];
  if (!canRead || states === null) return null;
  if (states.firstDeviceAvailable)
    return (
      <SettingsSection id="paired-devices-to-confirm" title="Paired devices to confirm">
        <SettingsRow
          title={`No confirmed device on ${label ?? "this machine"}.`}
          description={`Run \`${FIRST_DEVICE_COMMAND}\` on that machine.`}
        >
          <Button size="xs" onClick={() => copyToClipboard(FIRST_DEVICE_COMMAND, undefined)}>
            {isCopied ? "Copied" : "Copy command"}
          </Button>
        </SettingsRow>
        {states.firstDeviceCode === null ? null : (
          <SettingsRow title="Device confirmation code" description={states.firstDeviceCode} />
        )}
      </SettingsSection>
    );
  if (states.unconfirmed === 0) return null;
  if (!states.canConfirm)
    return (
      <SettingsSection id="paired-devices-to-confirm" title="Paired devices to confirm">
        <SettingsRow
          title={
            states.unconfirmed === 1
              ? "1 paired device isn't confirmed."
              : `${states.unconfirmed} paired devices aren't confirmed.`
          }
          description={
            states.confirmFrom
              ? `Open Sharing & access from ${states.confirmFrom} for ${label ?? "this machine"}.`
              : `On ${label ?? "this machine"}, open the desktop app or run \`banneret device list\` and \`banneret device confirm <id>\` in a terminal.`
          }
        />
        {states.firstDeviceCode === null ? null : (
          <SettingsRow title="Device confirmation code" description={states.firstDeviceCode} />
        )}
      </SettingsSection>
    );

  const confirm = async (sessionId: PersonDeviceStates["devices"][number]["sessionId"]) => {
    setBusy(sessionId);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, devices, {
      environmentId,
      input: { action: "confirm", sessionId, confirmed: true },
    });
    setBusy(null);
    if (reply._tag === "Success") setStates(reply.value);
    else setProblem(failure(reply.cause, "Could not confirm this device."));
  };
  const revoke = async (sessionId: PersonDeviceStates["devices"][number]["sessionId"]) => {
    setBusy(sessionId);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, authEnvironment.revokeClient, {
      environmentId,
      input: { sessionId },
    });
    if (reply._tag !== "Success") {
      setBusy(null);
      setProblem(failure(reply.cause, "Could not revoke this device."));
      return;
    }
    setStates(await askDevices(environmentId, { action: "list" }));
    setBusy(null);
  };

  const removeUnused = async () => {
    setBusy("remove-unused");
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, devices, {
      environmentId,
      input: { action: "remove-unused" },
    });
    setBusy(null);
    if (reply._tag === "Success") setStates(reply.value);
    else setProblem(failure(reply.cause, "Could not remove unused devices."));
  };

  return (
    <SettingsSection id="paired-devices-to-confirm" title="Paired devices to confirm">
      <SettingsRow
        title="Confirm a device only if it is yours."
        description={
          states.unused > 0
            ? "Revoke stale removes unconfirmed pairings that haven't been seen in at least 7 days."
            : "Each device lists what confirmation allows."
        }
      >
        {states.unused > 0 ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void removeUnused()}
          >
            {busy === "remove-unused" ? "Revoking…" : "Revoke stale"}
          </Button>
        ) : null}
      </SettingsRow>
      {waiting.map((device) => (
        <div key={device.sessionId} className={ITEM_ROW_CLASSNAME}>
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="truncate text-sm font-medium text-foreground">
                {device.label}
                {device.current ? " (this device)" : ""}
              </h3>
              <p className="break-words text-xs text-muted-foreground">
                {[
                  device.detail,
                  device.lastSeen === undefined
                    ? ""
                    : `Last seen ${deviceTime.format(device.lastSeen)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="text-xs text-warning-foreground">
                {device.linkedDevice === "organization"
                  ? "Confirmation recognizes the threads it started and lets its main orchestrator organize this machine."
                  : device.linkedDevice === "ownership"
                    ? "Confirmation recognizes the threads it started as yours."
                    : "Not confirmed: can't approve or change settings."}
              </p>
            </div>
            <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
              {!device.current ? (
                <Button
                  size="xs"
                  disabled={busy !== null}
                  onClick={() => void confirm(device.sessionId)}
                >
                  {busy === device.sessionId ? "Confirming…" : "Confirm"}
                </Button>
              ) : null}
              {device.current ? null : (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busy !== null}
                  onClick={() => void revoke(device.sessionId)}
                >
                  Revoke
                </Button>
              )}
            </div>
          </div>
        </div>
      ))}
      {problem === null ? null : (
        <SettingsRow title="That did not work" description={problem} role="alert" />
      )}
    </SettingsSection>
  );
}

// Banneret Hub: Settings → Access lists the devices paired with a link or T3 Connect that do not count as the
// person's yet, each with Confirm (from a device that does) and Revoke. Until confirmed, a device cannot
// approve or change settings. The server decides what counts; this only shows it.
import { useAtomValue } from "@effect/atom-react";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import { runtime } from "../lib/runtime";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
  makeOwnerDecision,
  personDeviceIdentityUrl,
  type SignedOwnerConfirmation,
  type PersonDeviceRequest,
  type PersonDeviceStates,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useEffect, useState } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../components/settings/itemRows";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { settingsScopeEnvironmentLabel } from "../components/settings/settingsScopeAxis";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";
import { useAccessEnvironment } from "../components/settings/useAccessEnvironment";
import { namedClipboardTarget, useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { FIRST_DEVICE_COMMAND, useFirstDeviceStatus } from "./firstDeviceStatus";
import { PeerGrantsSection } from "./CrossWorkspaceAccess";

const deviceTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
type PairedDevice = PersonDeviceStates["devices"][number];

const devices = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:person-devices",
  tag: PERSON_DEVICE_WS_METHOD,
});

/** The machine's answer, or null when it could not be asked. */
export async function askDevices(
  environmentId: EnvironmentId,
  input: PersonDeviceRequest,
): Promise<PersonDeviceStates | null> {
  let reply = await runAtomCommand(appAtomRegistry, devices, { environmentId, input });
  if (reply._tag !== "Success") return null;
  if (input.action !== "list") return reply.value;
  if (reply.value.identityChallenge) {
    const proof = await signOwnerDeviceProof(
      personDeviceIdentityUrl(environmentId, reply.value.identityChallenge),
    );
    if (proof) {
      const bound = await runAtomCommand(appAtomRegistry, devices, {
        environmentId,
        input: { action: "identify", proof },
      });
      if (bound._tag === "Success") reply = bound;
    }
  }
  return reply.value;
}

const signOwnerDeviceProof = (url: string) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
      return yield* signer.createProof({ method: "POST", url });
    }).pipe(Effect.orElseSucceed(() => undefined)),
  );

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
  const { candidates } = useAccessEnvironment(environmentId);
  return (
    <>
      {candidates
        .filter(
          (other) =>
            other.environmentId !== environmentId && other.connection.phase === "connected",
        )
        .map((other) => (
          <OtherMachineCode
            key={other.environmentId}
            environmentId={other.environmentId}
            label={settingsScopeEnvironmentLabel(other, candidates)}
          />
        ))}
      <PairedDevices environmentId={environmentId} />
      {environmentId !== null && environmentId !== primary ? (
        <PeerGrantsSection key={environmentId} environmentId={environmentId} />
      ) : null}
    </>
  );
}

function DeviceConfirmationCode({ label, code }: { label: string; code: string }) {
  return (
    <SettingsRow
      role="status"
      title={`Code to confirm this device on ${label}`}
      description={<code className="font-mono text-lg font-semibold text-foreground">{code}</code>}
    />
  );
}

function OtherMachineCode({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const canRead = useAtomValue(devices.permissionAtom(environmentId));
  const challenge = useFirstDeviceStatus(environmentId)?.challenge;
  const [loaded, setLoaded] = useState<{ challenge: string; code: string | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the selected session's code while its challenge is open
  useEffect(() => {
    if (!canRead || !challenge) return;
    let active = true;
    void askDevices(environmentId, { action: "list" }).then((reply) => {
      if (active) setLoaded({ challenge, code: reply?.firstDeviceCode ?? null });
    });
    return () => {
      active = false;
    };
  }, [canRead, challenge, environmentId]);
  if (!canRead || loaded?.challenge !== challenge || !loaded?.code) return null;
  return (
    <SettingsSection title="Device confirmation" hideTitle>
      <DeviceConfirmationCode label={label} code={loaded.code} />
    </SettingsSection>
  );
}

function PairedDeviceRow({
  device,
  grouped,
  busy,
  confirm,
  revoke,
}: {
  device: PairedDevice;
  grouped?: boolean;
  busy: string | null;
  confirm: (device: PairedDevice) => Promise<void>;
  revoke: (sessionId: PairedDevice["sessionId"]) => Promise<void>;
}) {
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          {!grouped || device.current ? (
            <h3 className="truncate text-sm font-medium text-foreground">
              {device.label}
              {device.current ? " (this device)" : ""}
            </h3>
          ) : null}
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
              ? "Confirmation lets its main orchestrator organize this machine. With Full access, its agents can list, read and message threads across workspaces."
              : device.linkedDevice === "ownership"
                ? "Confirmation recognizes the threads it started as yours. With Full access, its agents can list, read and message threads across workspaces."
                : "Not confirmed: can't approve or change settings."}
          </p>
        </div>
        {device.current ? null : (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            <Button size="xs" disabled={busy !== null} onClick={() => void confirm(device)}>
              {busy === device.sessionId ? "Confirming…" : "Confirm"}
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy !== null}
              onClick={() => void revoke(device.sessionId)}
            >
              Revoke
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PairedDevicesSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canRead = useAtomValue(devices.permissionAtom(environmentId));
  const status = useFirstDeviceStatus(environmentId);
  const { label, candidates } = useAccessEnvironment(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("confirm-first command"),
  });
  const [states, setStates] = useState<PersonDeviceStates | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [cleanup, setCleanup] = useState<"remove-unused" | "remove-duplicates" | null>(null);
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
  if (!canRead || states === null) return null;
  const machine = label ?? "this machine";
  const code =
    status?.challenge === null || states.firstDeviceCode === null ? null : (
      <DeviceConfirmationCode label={machine} code={states.firstDeviceCode} />
    );
  if (states.firstDeviceAvailable)
    return (
      <SettingsSection id="paired-devices-to-confirm" title="Paired devices to confirm">
        <SettingsRow
          title={`No confirmed device on ${machine}.`}
          description={`Run \`${FIRST_DEVICE_COMMAND}\` on that machine.`}
        >
          <Button size="xs" onClick={() => copyToClipboard(FIRST_DEVICE_COMMAND, undefined)}>
            {isCopied ? "Copied" : "Copy command"}
          </Button>
        </SettingsRow>
        {code}
      </SettingsSection>
    );
  const applied = states.devices.filter((device) => device.confirmedOn !== undefined);
  if (states.unconfirmed === 0 && code === null && applied.length === 0) return null;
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
              ? `Open Sharing & access from ${states.confirmFrom} for ${machine}.`
              : `On ${machine}, open the desktop app or run \`banneret device list\` and \`banneret device confirm <id>\` in a terminal.`
          }
        />
        {code}
      </SettingsSection>
    );

  const authorizeShell = async (source: PersonDeviceStates) => {
    const { confirmationHost: host, shellKey: identity, shellAuthorization } = source;
    if (shellAuthorization || !host || !identity) return source;
    const decision = await makeOwnerDecision(
      { origin: environmentId, host, identity, confirmed: true },
      signOwnerDeviceProof,
    );
    return decision
      ? ((await askDevices(environmentId, { action: "apply-confirmation", decision })) ?? source)
      : source;
  };

  const deliverToOtherHosts = async (
    decision: SignedOwnerConfirmation,
    source: PersonDeviceStates,
    device: PairedDevice,
    confirmed: boolean,
  ) => {
    await Promise.all(
      candidates.map(async (candidate) => {
        const other = candidate.environmentId;
        if (other === environmentId || candidate.connection.phase !== "connected") return;
        const remote = await askDevices(other, { action: "list" });
        if (!remote?.canConfirm) return;
        if (source.shellAuthorization)
          await askDevices(other, {
            action: "apply-confirmation",
            decision: source.shellAuthorization,
          });
        if (remote.shellAuthorization)
          await askDevices(environmentId, {
            action: "apply-confirmation",
            decision: remote.shellAuthorization,
          });
        if (!device.pairingKey) {
          await askDevices(other, { action: "apply-confirmation", decision });
          return;
        }
        for (const match of remote.devices) {
          if (match.pairingKey !== device.pairingKey || !match.confirmationIdentity) continue;
          const applicable = await makeOwnerDecision(
            {
              origin: environmentId,
              host: source.confirmationHost ?? machine,
              identity: match.confirmationIdentity,
              confirmed,
            },
            signOwnerDeviceProof,
          );
          if (applicable)
            await askDevices(other, { action: "apply-confirmation", decision: applicable });
        }
      }),
    );
  };

  const confirm = async (device: PairedDevice, confirmed = true, dropCredential = false) => {
    const { sessionId, label, confirmationIdentity } = device;
    setBusy(sessionId);
    setProblem(null);
    const host = states.confirmationHost;
    const decision =
      confirmationIdentity && host
        ? await makeOwnerDecision(
            {
              origin: environmentId,
              host,
              identity: confirmationIdentity,
              confirmed,
            },
            signOwnerDeviceProof,
          )
        : undefined;
    // A revoke with no withdrawal to sign is only a revoke, as it is without device confirmation.
    const reply =
      dropCredential && !decision
        ? undefined
        : await runAtomCommand(appAtomRegistry, devices, {
            environmentId,
            input: { action: "confirm", sessionId, confirmed, ...(decision && { decision }) },
          });
    if (reply && reply._tag !== "Success") {
      setBusy(null);
      setProblem(failure(reply.cause, "Could not confirm this device."));
      return;
    }
    const answered = reply?.value ?? states;
    const updated = decision ? await authorizeShell(answered) : answered;
    if (decision) void deliverToOtherHosts(decision, updated, device, confirmed);
    if (dropCredential) {
      const revoked = await runAtomCommand(appAtomRegistry, authEnvironment.revokeClient, {
        environmentId,
        input: { sessionId },
      });
      if (revoked._tag !== "Success")
        setProblem(failure(revoked.cause, "Could not revoke this device."));
      setStates(await askDevices(environmentId, { action: "list" }));
    } else {
      setStates(updated);
      toastManager.add({
        type: "success",
        title: confirmed ? `${label} confirmed` : `Confirmation removed for ${label}`,
      });
    }
    setBusy(null);
  };

  const revoke = async (sessionId: PairedDevice["sessionId"]) => {
    const device = states.devices.find((entry) => entry.sessionId === sessionId);
    if (device) await confirm(device, false, true);
  };

  const removeUnused = async (action: "remove-unused" | "remove-duplicates") => {
    setCleanup(null);
    setBusy(action);
    setProblem(null);
    const reply = await runAtomCommand(appAtomRegistry, devices, {
      environmentId,
      input: { action },
    });
    setBusy(null);
    if (reply._tag === "Success") setStates(reply.value);
    else setProblem(failure(reply.cause, "Could not remove unused devices."));
  };
  const waiting = new Map<string, PairedDevice[]>();
  for (const device of states.devices) {
    if (!device.confirmable) continue;
    const group = waiting.get(device.label);
    if (group) group.push(device);
    else waiting.set(device.label, [device]);
  }

  return (
    <SettingsSection
      id="paired-devices-to-confirm"
      title={states.unconfirmed > 0 ? "Paired devices to confirm" : "Paired devices"}
    >
      {code}
      {states.unconfirmed > 0 ? (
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
              onClick={() => setCleanup("remove-unused")}
            >
              {busy === "remove-unused" ? "Revoking…" : "Revoke stale"}
            </Button>
          ) : null}
        </SettingsRow>
      ) : null}
      {applied.map((device) => (
        <SettingsRow
          key={device.sessionId}
          title={device.label}
          description={`Confirmed on ${device.confirmedOn}, applied here`}
        >
          <Button
            size="xs"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void confirm(device, false)}
          >
            Remove confirmation
          </Button>
        </SettingsRow>
      ))}
      {Array.from(waiting, ([name, group]) => {
        const [device, ...duplicates] = group;
        if (!device) return null;
        return duplicates.length === 0 && !device.desktopDuplicate ? (
          <PairedDeviceRow
            key={name}
            device={device}
            busy={busy}
            confirm={confirm}
            revoke={revoke}
          />
        ) : (
          <div key={name}>
            {group.some((entry) => entry.desktopDuplicate) ? (
              <SettingsRow
                title={name}
                description={`${group.length} unconfirmed ${group.length === 1 ? "pairing" : "pairings"}`}
              >
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setCleanup("remove-duplicates")}
                >
                  Revoke all unconfirmed duplicates
                </Button>
              </SettingsRow>
            ) : null}
            <details>
              <summary className="cursor-pointer break-words px-3 py-3 text-sm font-medium sm:px-4">
                {group.some((entry) => entry.desktopDuplicate) ? (
                  "View pairings"
                ) : (
                  <>
                    {name} <span className="text-muted-foreground">({group.length} pairings)</span>
                  </>
                )}
              </summary>
              <div className="ml-3 border-l border-border sm:ml-4">
                {group.map((entry) => (
                  <PairedDeviceRow
                    key={entry.sessionId}
                    device={entry}
                    grouped
                    busy={busy}
                    confirm={confirm}
                    revoke={revoke}
                  />
                ))}
              </div>
            </details>
          </div>
        );
      })}
      {problem === null ? null : (
        <SettingsRow title="That did not work" description={problem} role="alert" />
      )}
      <AlertDialog
        open={cleanup !== null}
        onOpenChange={(open) => {
          if (!open) setCleanup(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {cleanup === "remove-duplicates"
                ? "Revoke duplicate desktop pairings?"
                : "Revoke stale pairings?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {cleanup === "remove-duplicates"
                ? `Older unconfirmed desktop pairings on ${machine} will be revoked.`
                : `Unconfirmed devices on ${machine} that have been inactive for at least 7 days will need to pair again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (cleanup) void removeUnused(cleanup);
              }}
            >
              Revoke pairings
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

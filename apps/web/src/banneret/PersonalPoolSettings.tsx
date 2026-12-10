import { usePrimaryEnvironmentId } from "../state/environments";
import { useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Textarea } from "../components/ui/textarea";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { enrolmentRpc, useEnrolmentView } from "./enrolmentStore";
import { usePoolResources, useReadingOutcome } from "./ui/MachineResources";
import { SandboxControlSettings, useSandboxControlPerson } from "./SandboxControlSettings";
import { useWorkspaces } from "./workspacesStore";
import {
  readScopedWorkspaceChoice,
  useScopedWorkspaceChoice,
  useWorkspaceBinding,
} from "./workspaceScope";

export const personalNetworkSection = "personal-sandbox-network";

export function usePersonalPool(environmentId: EnvironmentId | null) {
  return useReadingOutcome(
    environmentId,
    () => enrolmentRpc.personalSettings(environmentId!, { kind: "read" }),
    () => 4000,
  );
}

export function PersonalPoolSettingsEntry() {
  const primary = usePrimaryEnvironmentId();
  const workspaceId = useScopedWorkspaceChoice();
  const workspace = useWorkspaces().find((entry) => entry.id === workspaceId);
  const relayOrigin = workspace?.relay?.origin ?? null;
  const environmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : primary,
  });
  return environmentId && (workspaceId === null || relayOrigin !== null) ? (
    <PersonalPoolSettings
      key={JSON.stringify([environmentId, workspaceId, relayOrigin])}
      {...{ environmentId, workspaceId, relayOrigin }}
    />
  ) : null;
}

function PersonalPoolSettings({
  environmentId,
  workspaceId,
  relayOrigin,
}: {
  environmentId: EnvironmentId;
  workspaceId: string | null;
  relayOrigin: string | null;
}) {
  const [edited, setEdited] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [saved, setSaved] = useState<readonly string[]>();
  const [registered, setRegistered] = useState<boolean>();
  const [remove, setRemove] = useState(false);
  const companyMode = workspaceId !== null;
  const status = usePersonalPool(companyMode ? null : environmentId);
  const local = status?.ok ? status.value : null;
  const companyView = useEnrolmentView(environmentId, relayOrigin);
  const companyTarget =
    companyMode &&
    relayOrigin !== null &&
    companyView?.state === "configured" &&
    companyView.workspaceId === workspaceId
      ? { relayOrigin, environmentId }
      : null;
  const companyPool = usePoolResources(companyTarget, companyTarget !== null);
  const hostId = companyView?.machineId ? `personal-${companyView.machineId}` : null;
  const companyReady = companyTarget !== null && hostId !== null && companyPool?.personal === "on";
  const companyRegistered =
    companyReady &&
    companyPool.hosts.some((host) => host.kind === "personal" && host.hostId === hostId);
  const companyRuntime = useReadingOutcome(
    companyRegistered ? JSON.stringify([environmentId, workspaceId, relayOrigin, hostId]) : null,
    () => enrolmentRpc.personalRuntime(companyTarget!),
  );
  const runtime =
    companyRuntime?.ok && companyRuntime.value?.hostId === hostId ? companyRuntime.value : null;
  const companyPerson = useSandboxControlPerson(environmentId, companyReady);
  const active = registered ?? (companyMode ? companyRegistered : (local?.registered ?? false));
  const allowlist = saved ?? (companyMode ? runtime?.allowlist : local?.allowlist) ?? [];
  const canRegister = companyMode ? companyReady && companyPerson : local?.configured === true;
  const canRemove = !companyMode && canRegister && active;
  const canEdit = companyMode ? companyPerson && runtime !== null : local?.configured === true;

  const binding = useWorkspaceBinding();

  async function update(kind: "register" | "remove" | "network") {
    if (
      readScopedWorkspaceChoice(binding) !== workspaceId ||
      pending ||
      !(kind === "register" ? canRegister : kind === "remove" ? canRemove : canEdit)
    )
      return;
    setPending(true);
    setMessage(undefined);
    try {
      if (kind === "register" && companyMode && companyTarget) {
        const result = await enrolmentRpc.registerPersonal(companyTarget);
        if (result.ok) setRegistered(true);
        else setMessage(result.message);
      } else {
        const result = await enrolmentRpc.personalSettings(
          environmentId,
          kind === "network"
            ? { kind: "network", allowlist: (edited ?? "").split(/\s+/).filter(Boolean) }
            : { kind: "enable", workspaceId, enabled: kind === "register" },
        );
        if (!result.ok) {
          setMessage(result.message);
        } else if (kind !== "network") {
          setRegistered(result.value.registered);
          setRemove(false);
        } else {
          setSaved(result.value.allowlist);
          setEdited(undefined);
        }
      }
    } catch {
      setMessage("Could not save your Personal Pool settings.");
    }
    setPending(false);
  }

  if (companyMode ? !companyReady : local === null) return null;
  return (
    <>
      <SettingsSection title="Personal host">
        <SettingsRow
          title={active ? "Personal host registered" : "Register a personal host"}
          description={
            active
              ? "Only you can book sandboxes on this machine."
              : local?.removed
                ? "This machine was removed from Personal Pool."
                : local?.configured || companyMode
                  ? "Offer sandbox slots from this Linux machine."
                  : "Set up the Pool runner on this Linux machine to offer sandbox slots."
          }
          control={
            active ? (
              <Link to="/pool" className="text-sm underline underline-offset-2">
                Open Pool
              </Link>
            ) : canRegister ? (
              <Button size="sm" disabled={pending} onClick={() => void update("register")}>
                Register personal host
              </Button>
            ) : null
          }
        />
        {canRemove && (
          <SettingsRow
            title="Remove personal host"
            description="Ends bookings and removes this machine from Personal Pool."
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => setRemove(true)}
              >
                Remove…
              </Button>
            }
          />
        )}
        <Dialog open={canRemove && remove} onOpenChange={setRemove}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Remove this personal host?</DialogTitle>
              <DialogDescription>
                Its sandbox bookings will end. Save your work outside the sandboxes first.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemove(false)}>
                Keep host
              </Button>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() => void update("remove")}
              >
                Remove host
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
        {message && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
      </SettingsSection>
      {canEdit && (
        <SettingsSection id={personalNetworkSection} title="Sandbox network">
          <SettingsRow
            title="Network allowlist"
            description="Allow access to extra IP addresses or ranges from new sandboxes. Enter one per line."
            control={
              <div className="grid max-w-full gap-2">
                <Textarea
                  aria-label="Network allowlist"
                  rows={3}
                  className="w-48 max-w-full"
                  value={edited ?? allowlist.join("\n")}
                  onChange={(event) => setEdited(event.currentTarget.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={edited === undefined || pending}
                  onClick={() => void update("network")}
                >
                  Save
                </Button>
              </div>
            }
          />
        </SettingsSection>
      )}
      {(companyMode || local?.configured) && (
        <SandboxControlSettings
          environmentId={environmentId}
          relayOrigin={companyTarget?.relayOrigin}
        />
      )}
    </>
  );
}

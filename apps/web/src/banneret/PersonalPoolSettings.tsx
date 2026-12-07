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
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import { usePoolResources, useReadingOutcome } from "./ui/MachineResources";
import { SandboxControlSettings } from "./SandboxControlSettings";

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
  const environmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : primary,
  });
  return environmentId ? (
    <PersonalPoolSettings key={environmentId} environmentId={environmentId} />
  ) : null;
}

function PersonalPoolSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const [edited, setEdited] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [saved, setSaved] = useState<readonly string[]>();
  const [registered, setRegistered] = useState<boolean>();
  const [remove, setRemove] = useState(false);
  const enterprise = useEnterpriseFeed();
  const status = usePersonalPool(environmentId);
  const local = status?.ok ? status.value : null;
  const origin = enterprise?.target.relayOrigin ?? null;
  const companyView = useEnrolmentView(environmentId, origin);
  const companyTarget = origin === null ? null : { relayOrigin: origin, environmentId };
  const companyPool = usePoolResources(
    companyTarget,
    enterprise?.feed.sections.includes("pool") === true,
  );
  const companyMachine = companyView?.machineId;
  const companyMode =
    companyTarget !== null && companyMachine !== undefined && companyPool?.personal === "on";
  const companyRegistered =
    companyMode &&
    companyPool.hosts.some(
      (host) => host.kind === "personal" && host.hostId === `personal-${companyMachine}`,
    );
  const companyRuntime = useReadingOutcome(
    companyMode && companyTarget ? `${environmentId}/${companyTarget.relayOrigin}` : null,
    () => enrolmentRpc.personalRuntime(companyTarget!),
  );
  const runtime = companyRuntime?.ok ? companyRuntime.value : null;
  const active = registered ?? (companyMode ? companyRegistered : (local?.registered ?? false));
  const allowlist = saved ?? runtime?.allowlist ?? local?.allowlist ?? [];
  const configured = local?.configured === true;
  const canEdit = local !== null && (companyMode || configured);

  async function update(kind: "register" | "network") {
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
          kind === "register"
            ? { kind: "enable", enabled: !active }
            : { kind: "network", allowlist: (edited ?? "").split(/\s+/).filter(Boolean) },
        );
        if (!result.ok) {
          setMessage(result.message);
        } else if (kind === "register") {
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

  if (!companyMode && !configured && local === null) return null;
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
                : configured || companyMode
                  ? "Offer sandbox slots from this Linux machine."
                  : "Set up the Pool runner on this Linux machine to offer sandbox slots."
          }
          control={
            active ? (
              <Link to="/pool" className="text-sm underline underline-offset-2">
                Open Pool
              </Link>
            ) : (
              <Button
                size="sm"
                disabled={!canEdit || pending}
                onClick={() => void update("register")}
              >
                Register personal host
              </Button>
            )
          }
        />
        {active && !companyMode && (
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
        <Dialog open={remove} onOpenChange={setRemove}>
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
                onClick={() => void update("register")}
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
      {(companyMode || configured) && <SandboxControlSettings environmentId={environmentId} />}
    </>
  );
}

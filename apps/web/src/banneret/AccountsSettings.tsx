import { staleIdentityLine } from "./enterprise.logic";
import { WorkspaceRoles } from "./chat/Roles";
import { WorkspaceSafeguards } from "./Safeguards";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { SettingsSection, SettingsSearchTarget } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { usePrimaryEnvironmentId } from "../state/environments";
import { accountMatch, useTrackerLogins } from "./accountIdentity";
import { enrolmentRpc, useEnrolmentViews } from "./enrolmentStore";
import { openWorkspaceDialog } from "./workspacesStore";

function TailscaleLogin({ environmentId }: { environmentId: EnvironmentId }) {
  const setting = useSearchableSetting();
  const [login, setLogin] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read this machine only while Accounts is open
  useEffect(() => {
    let current = true;
    void enrolmentRpc.tailscaleLogin(environmentId).then((result) => {
      if (current) setLogin(result.ok ? result.value : null);
    });
    return () => {
      current = false;
    };
  }, [environmentId]);
  return (
    <SettingsSearchTarget {...setting("account-tailscale")}>
      Tailscale: {login ?? "Not available"}
    </SettingsSearchTarget>
  );
}

function MachineAccounts({
  environmentId,
  label,
  local,
  first,
}: {
  environmentId: EnvironmentId;
  label: string;
  local: boolean;
  first: boolean;
}) {
  const setting = useSearchableSetting();
  const logins = useTrackerLogins(environmentId);
  const views = useEnrolmentViews(environmentId);
  return (
    <div className="space-y-1 border-b px-4 py-3 text-sm last:border-0">
      <h3 className="font-medium">
        {label}
        {local && " (this machine)"}
      </h3>
      <SettingsSearchTarget {...(first && setting("account-tracker"))}>
        {logins.length === 0
          ? "Trackers: Not available"
          : logins.map((entry) => (
              <p key={entry.label}>
                {entry.label}: {entry.login}
              </p>
            ))}
      </SettingsSearchTarget>
      {local && <TailscaleLogin environmentId={environmentId} />}
      <SettingsSearchTarget {...(first && setting("account-relay"))}>
        {!views.length && <p>Relay: Not available</p>}
        {views.map((view) => {
          const match = accountMatch(logins, view.me?.login);
          return (
            <div key={view.relayOrigin} className="mt-2">
              <p>
                {view.displayName ?? view.relayOrigin} · Relay:{" "}
                {view.me
                  ? `${view.me.login} · ${view.me.role.name}`
                  : view.staleLogin === undefined
                    ? "Not available"
                    : staleIdentityLine(view.staleLogin)}{" "}
                · Machine: {view.label ?? "Not available"}
              </p>
              <p className={match === false ? "text-warning" : "text-muted-foreground"}>
                {match === null
                  ? "Account match unavailable"
                  : match
                    ? "Tracker account matches"
                    : "Tracker accounts differ from relay"}
              </p>
              <Button
                variant="link"
                size="sm"
                onClick={() => openWorkspaceDialog({ kind: "machines", origin: view.relayOrigin })}
              >
                Machines
              </Button>
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  openWorkspaceDialog({
                    kind: "enterprise",
                    origin: view.relayOrigin,
                    environmentId,
                  })
                }
              >
                Relay sign-in
              </Button>
            </div>
          );
        })}
      </SettingsSearchTarget>
    </div>
  );
}

export function AccountsSettings({
  machines,
}: {
  machines: ReadonlyArray<{ environmentId: EnvironmentId; label: string }>;
}) {
  const setting = useSearchableSetting();
  const primary = usePrimaryEnvironmentId();
  return (
    <SettingsSection {...setting("accounts")}>
      <SettingsSearchTarget {...setting("account-roles")}>
        <WorkspaceRoles />
      </SettingsSearchTarget>
      <WorkspaceSafeguards />
      {machines.map((machine, index) => (
        <MachineAccounts
          key={machine.environmentId}
          {...machine}
          first={index === 0}
          local={machine.environmentId === primary}
        />
      ))}
      <a className="block px-4 py-2 text-sm underline" href="/settings/source-control">
        Tracker sign-in settings
      </a>
    </SettingsSection>
  );
}

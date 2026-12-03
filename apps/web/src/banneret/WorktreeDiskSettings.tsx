import { useActiveFeature } from "./featuresStore";
// Banneret Hub: Settings → Worktrees shows what the worktrees on each connected machine use, so disk
// use is found where cleanup is set, also in a Personal workspace that has no Machines dialog.
import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { AsyncResult } from "effect/reactivity";
import { Link } from "@tanstack/react-router";

import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { useEnvironmentIdentities, useEnvironments } from "../state/environments";
import { peerLinkEnvironment } from "../state/peerLinks";
import { WorktreeDiskLine } from "./WorktreeDiskLine";

const linkedMachineNames = environmentAtomList("worktree-disk:linked-machines", (environmentId) =>
  peerLinkEnvironment.names({ environmentId, input: {} }),
);

export function WorktreeDiskSection() {
  return useActiveFeature("worktreeHousekeeping") ? <WorktreeDiskSettings /> : null;
}

function WorktreeDiskSettings() {
  const setting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const identities = useEnvironmentIdentities();
  const { environments } = useEnvironments();
  const links = useAtomValue(
    linkedMachineNames(
      environmentIdsKey(
        connectedEnvironments
          .filter(({ serverConfig }) => offersLinkedEnvironments(serverConfig))
          .map(({ environmentId }) => environmentId),
      ),
    ),
  );
  if (connectedEnvironments.length === 0) return null;

  const connected = new Set(
    environments
      .filter(({ connection }) => connection.phase === "connected")
      .map(({ environmentId }) => environmentId),
  );
  const labels = new Map(identities.map(({ environmentId, label }) => [environmentId, label]));
  const machines = new Map(
    connectedEnvironments.map(({ environmentId }) => {
      connected.add(environmentId);
      return [environmentId, labels.get(environmentId) ?? "This machine"];
    }),
  );
  for (const result of links) {
    for (const { environmentId, label } of AsyncResult.getOrElse(result, () => ({ links: [] }))
      .links) {
      if (!machines.has(environmentId))
        machines.set(environmentId, labels.get(environmentId) ?? label);
    }
  }
  return (
    <SettingsSection id="worktree-disk" title="Disk use">
      <SettingsRow
        {...setting("worktree-disk")}
        description={
          <>
            Worktrees with unsaved work are kept, and ask in{" "}
            <Link className="underline" to="/needs">
              Needs you
            </Link>
            .
          </>
        }
        control={
          <ul className="flex flex-col gap-1">
            {Array.from(machines, ([environmentId, label]) => (
              <li key={environmentId} className="flex flex-col">
                <span className="text-sm">{label}</span>
                {connected.has(environmentId) ? (
                  <WorktreeDiskLine environmentId={environmentId} />
                ) : (
                  <p className="text-muted-foreground text-xs">
                    Connect to this machine to see disk use.
                  </p>
                )}
              </li>
            ))}
          </ul>
        }
      />
    </SettingsSection>
  );
}

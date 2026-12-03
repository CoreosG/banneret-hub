import { useActiveFeature } from "./featuresStore";
// Banneret Hub: Settings → Worktrees shows what the worktrees on each connected machine use, so disk
// use is found where cleanup is set, also in a Personal workspace that has no Machines dialog.
import { Link } from "@tanstack/react-router";

import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { useEnvironmentIdentities } from "../state/environments";
import { WorktreeDiskLine } from "./WorktreeDiskLine";

export function WorktreeDiskSection() {
  return useActiveFeature("worktreeHousekeeping") ? <WorktreeDiskSettings /> : null;
}

function WorktreeDiskSettings() {
  const setting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const identities = useEnvironmentIdentities();
  if (connectedEnvironments.length === 0) return null;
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
            {connectedEnvironments.map(({ environmentId }) => (
              <li key={environmentId} className="flex flex-col">
                <span className="text-sm">
                  {identities.find((entry) => entry.environmentId === environmentId)?.label ??
                    "This machine"}
                </span>
                <WorktreeDiskLine environmentId={environmentId} />
              </li>
            ))}
          </ul>
        }
      />
    </SettingsSection>
  );
}

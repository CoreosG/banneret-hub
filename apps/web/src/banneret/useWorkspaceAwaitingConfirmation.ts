// Banneret Hub: a company workspace looks empty on a device nobody has confirmed, so its empty
// screens ask for the confirmation instead (docs/hub/map/safety.md#safeguards).
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnrolmentStore } from "./enrolmentStore";
import { useFirstDeviceStatus } from "./firstDeviceStatus";
import { machineAskingConfirmation } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

/** The shown company workspace and the machine holding it back from this device, or null. */
export function useWorkspaceAwaitingConfirmation() {
  const activeId = useScopedWorkspaceChoice();
  const workspace = useWorkspaces().find((entry) => entry.id === activeId);
  const primary = usePrimaryEnvironmentId();
  const environmentId = useEnrolmentStore((state) =>
    machineAskingConfirmation(state.views, workspace?.relay?.origin, primary),
  );
  const unconfirmed = useFirstDeviceStatus(environmentId)?.unconfirmed === true;
  return workspace && environmentId && unconfirmed
    ? { environmentId, workspace: workspace.name }
    : null;
}

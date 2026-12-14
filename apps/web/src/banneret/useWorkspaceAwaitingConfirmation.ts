// Banneret Hub: a company workspace looks empty on a device nobody has confirmed, so its empty
// screens ask for the confirmation instead (docs/hub/map/safety.md#safeguards).
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnrolmentStore } from "./enrolmentStore";
import { useUnconfirmedMachine } from "./firstDeviceStatus";
import { machinesAskingConfirmation } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

/** The shown company workspace and the machine holding it back from this device, or null. */
export function useWorkspaceAwaitingConfirmation() {
  const activeId = useScopedWorkspaceChoice();
  const workspace = useWorkspaces().find((entry) => entry.id === activeId);
  const primary = usePrimaryEnvironmentId();
  const views = useEnrolmentStore((state) => state.views);
  const origin = workspace?.relay?.origin;
  const candidates = machinesAskingConfirmation(views, origin, primary);
  const environmentId = useUnconfirmedMachine(candidates);
  if (!workspace || !environmentId) return null;
  const machine = views[environmentId]?.find(
    (view) => view.state === "configured" && view.relayOrigin === origin,
  );
  return {
    environmentId,
    workspace: workspace.name,
    machineLabel: machine?.state === "configured" ? machine.label : undefined,
  };
}

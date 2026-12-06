import { PinnedPortForwardsRestorer } from "../components/ports/PinnedPortForwardsRestorer";
import { PortsDialogHost } from "../components/ports/PortsDialog";
import { NoModelNavigation } from "./noModel";
import { OrchestratorSetupHost } from "./OrchestratorSetup";
import { ThreadMoveHost } from "./ThreadMoveHost";
import { UnconfirmedDevicesNotice } from "./UnconfirmedDevicesNotice";
import { WorkspacesHost } from "./WorkspacesHost";

export function BanneretDialogs() {
  return (
    <>
      <PinnedPortForwardsRestorer />
      <PortsDialogHost />
      <WorkspacesHost />
      <NoModelNavigation />
      <ThreadMoveHost />
      <OrchestratorSetupHost />
      <UnconfirmedDevicesNotice />
    </>
  );
}

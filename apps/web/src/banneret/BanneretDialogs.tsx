import { PinnedPortForwardsRestorer } from "../components/ports/PinnedPortForwardsRestorer";
import { PortsDialogHost } from "../components/ports/PortsDialog";
import { NoModelNavigation } from "./noModel";
import { ThreadMoveHost } from "./ThreadMoveHost";
import { WorkspacesHost } from "./WorkspacesHost";

export function BanneretDialogs() {
  return (
    <>
      <PinnedPortForwardsRestorer />
      <PortsDialogHost />
      <WorkspacesHost />
      <NoModelNavigation />
      <ThreadMoveHost />
    </>
  );
}

// Banneret Hub: the body of the fork's right panel surfaces. Kept apart from rightPanelSurfaces so
// the tab strip does not load the panels.
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

import PortsPanel from "../components/ports/PortsPanel";
import type { RightPanelSurface } from "../rightPanelStore";
import { CompanyChatSurface } from "./orchestratorSurface/CompanyChat";
import { OrchestratorPanel } from "./orchestratorSurface/OrchestratorPanel";
import { TaskPanel } from "./TaskPanel";

export const rightPanelContent = (
  // Also reached by upstream kinds rendered elsewhere, such as a workflow run.
  surface: RightPanelSurface,
  threadRef: ScopedThreadRef,
  environmentId: EnvironmentId,
  visible: boolean,
) =>
  // A person tab opens only on the Team page, which renders its body itself.
  surface.kind === "task" ? (
    <TaskPanel surface={surface} threadRef={threadRef} />
  ) : surface.kind === "company-chat" ? (
    <CompanyChatSurface threadRef={threadRef} />
  ) : surface.kind === "orchestrator" ? (
    <OrchestratorPanel threadRef={threadRef} />
  ) : surface.kind === "ports" ? (
    <PortsPanel environmentId={environmentId} visible={visible} />
  ) : null;

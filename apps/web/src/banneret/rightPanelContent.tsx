// Banneret Hub: the body of the fork's right panel surfaces. Kept apart from rightPanelSurfaces so
// the tab strip does not load the panels.
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

import PortsPanel from "../components/ports/PortsPanel";
import type { RightPanelSurface } from "../rightPanelStore";
import { TaskPanel } from "./TaskPanel";

export const rightPanelContent = (
  surface: Extract<RightPanelSurface, { kind: "ports" | "task" | "person" }>,
  threadRef: ScopedThreadRef,
  environmentId: EnvironmentId,
  visible: boolean,
) =>
  // A person tab opens only on the Team page, which renders its body itself.
  surface.kind === "person" ? null : surface.kind === "task" ? (
    <TaskPanel surface={surface} threadRef={threadRef} />
  ) : (
    <PortsPanel environmentId={environmentId} visible={visible} />
  );

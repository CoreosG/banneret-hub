// Banneret Hub: the tab title and icon of the fork's right panel surfaces.
import { CircleDotIcon, MessagesSquareIcon, UserIcon } from "lucide-react";

import {
  PortsIcon,
  usePortsSurfaceActions as usePortsActions,
} from "../components/ports/PortsIcon";
import type { RightPanelSurface } from "../rightPanelStore";
import { OrchestratorIcon } from "./orchestratorSurface/OrchestratorIcon";
import { useOrchestratorSurfaceActions } from "./orchestratorSurface/launcher";
import { personTabTitle } from "./personSurface";
import { taskTabTitle } from "./taskSurface";

/** The fork's entries in the "Open a surface" menu: Orchestrator (orchestrator threads only) and Ports. */
export const usePortsSurfaceActions = () => [
  ...useOrchestratorSurfaceActions(),
  ...usePortsActions(),
];

type BanneretSurface = Extract<
  RightPanelSurface,
  { kind: "ports" | "task" | "person" | "orchestrator" | "company-chat" }
>;

export const title = (surface: BanneretSurface) =>
  surface.kind === "task"
    ? taskTabTitle(surface)
    : surface.kind === "person"
      ? personTabTitle(surface)
      : surface.kind === "orchestrator"
        ? "Orchestrator"
        : surface.kind === "company-chat"
          ? "Company chat"
          : "Ports";

export const icon = (surface: BanneretSurface) =>
  surface.kind === "task" ? (
    <CircleDotIcon className="size-3 shrink-0" />
  ) : surface.kind === "person" ? (
    <UserIcon className="size-3 shrink-0" />
  ) : surface.kind === "company-chat" ? (
    <MessagesSquareIcon className="size-3 shrink-0" />
  ) : surface.kind === "orchestrator" ? (
    <OrchestratorIcon
      className="size-3"
      {...(surface.projectId ? { project: { id: surface.projectId } } : {})}
    />
  ) : (
    <PortsIcon className="size-3" />
  );

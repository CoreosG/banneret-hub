// Banneret Hub: the tab title and icon of the fork's right panel surfaces.
import { CircleDotIcon, UserIcon } from "lucide-react";

import { PortsIcon } from "../components/ports/PortsIcon";
import type { RightPanelSurface } from "../rightPanelStore";
import { personTabTitle } from "./personSurface";
import { taskTabTitle } from "./taskSurface";

export { usePortsSurfaceActions } from "../components/ports/PortsIcon";

type BanneretSurface = Extract<RightPanelSurface, { kind: "ports" | "task" | "person" }>;

export const title = (surface: BanneretSurface) =>
  surface.kind === "task"
    ? taskTabTitle(surface)
    : surface.kind === "person"
      ? personTabTitle(surface)
      : "Ports";

export const icon = (surface: BanneretSurface) =>
  surface.kind === "task" ? (
    <CircleDotIcon className="size-3 shrink-0" />
  ) : surface.kind === "person" ? (
    <UserIcon className="size-3 shrink-0" />
  ) : (
    <PortsIcon className="size-3" />
  );

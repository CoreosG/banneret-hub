// Banneret Hub: the right panel's fork tabs, spread into rightPanelStore.ts's kinds and surfaces.
import type { TaskSurface } from "./taskSurface";

/** "ports": every listening port on the environment's host. "task": a company relay task. */
export const BANNERET_PANEL_KINDS = ["ports", "task"] as const;

export type BanneretPanelSurface = { id: "ports"; kind: "ports" } | TaskSurface;

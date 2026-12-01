// Banneret Hub: the right panel's fork tabs, spread into rightPanelStore.ts's kinds and surfaces.
import type { PersonSurface } from "./personSurface";
import type { TaskSurface } from "./taskSurface";

/**
 * "ports": every listening port on the environment's host. "task": a company relay task. "person": a
 * colleague, opened from the Team page.
 */
export const BANNERET_PANEL_KINDS = ["ports", "task", "person"] as const;

export type BanneretPanelSurface = { id: "ports"; kind: "ports" } | TaskSurface | PersonSurface;

/** The Banneret tabs a page opens itself (a task, a person); the add menu opens none of them. */
export type BTab = "task" | "person";
/** What `openTask` opens as a peer tab. */
export type OpenedTab = TaskSurface | PersonSurface;

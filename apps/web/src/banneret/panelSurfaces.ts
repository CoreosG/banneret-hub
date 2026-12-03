// Banneret Hub: the right panel's additional tabs.
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { RightPanelSurface } from "../rightPanelStore";
import type { PersonSurface } from "./personSurface";
import type { TaskSurface } from "./taskSurface";

/**
 * "ports": every listening port on the environment's host. "task": a company relay task. "person": a
 * colleague, opened from the Team page.
 */
const BANNERET_PANEL_KINDS = ["ports", "task", "person"] as const;

export type BanneretPanelSurface = { id: "ports"; kind: "ports" } | TaskSurface | PersonSurface;

export function isPanelKind(upstreamKinds: readonly string[], kind: unknown) {
  return (
    typeof kind === "string" &&
    (upstreamKinds.includes(kind) || (BANNERET_PANEL_KINDS as readonly string[]).includes(kind))
  );
}

export function reopenBanneretPanel(
  ref: ScopedThreadRef,
  surface: RightPanelSurface,
  open: (ref: ScopedThreadRef, surface: BanneretPanelSurface) => void,
): surface is BanneretPanelSurface {
  if (surface.kind !== "task" && surface.kind !== "person" && surface.kind !== "ports")
    return false;
  open(ref, surface);
  return true;
}

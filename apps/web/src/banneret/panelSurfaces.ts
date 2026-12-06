// Banneret Hub: the right panel's additional tabs.
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { RightPanelSurface } from "../rightPanelStore";
import type { CompanyChatTab, OrchestratorSurface } from "./orchestratorSurface/surface";
import type { PersonSurface } from "./personSurface";
import type { TaskSurface } from "./taskSurface";

/**
 * "ports": every listening port on the environment's host. "task": a company relay task. "person": a
 * colleague, opened from the Team page. "orchestrator": an orchestrator thread's Work, Memory and Setup.
 */
const BANNERET_PANEL_KINDS = ["ports", "task", "person", "orchestrator", "company-chat"] as const;

export type BanneretPanelSurface =
  | { id: "ports"; kind: "ports" }
  | TaskSurface
  | PersonSurface
  | OrchestratorSurface
  | CompanyChatTab;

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
  if (!(BANNERET_PANEL_KINDS as readonly string[]).includes(surface.kind)) return false;
  open(ref, surface as BanneretPanelSurface);
  return true;
}

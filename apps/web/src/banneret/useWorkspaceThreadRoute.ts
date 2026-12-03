import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useState } from "react";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";

export function useWorkspaceThreadRoute() {
  const route = useShownThreadRouteTarget();
  const { decision } = useWorkspaceRouteDecision();
  const target = route.shownTarget;
  const key =
    target?.kind === "draft" ? target.draftId : target ? scopedThreadKey(target.threadRef) : null;
  const [accepted, setAccepted] = useState<{ key: string; target: ThreadRouteTarget } | null>(null);
  if (decision === null && key !== null && route.shownTarget && accepted?.key !== key) {
    setAccepted({ key, target: route.shownTarget });
  }
  if (!route.modalOpen && !route.shownTarget && accepted !== null) setAccepted(null);
  if (route.modalOpen) return { ...route, shownTarget: accepted?.target ?? null };
  return decision === null || (key !== null && key === accepted?.key)
    ? route
    : { ...route, shownTarget: null };
}

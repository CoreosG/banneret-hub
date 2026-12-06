// Banneret Hub: the usage chip in an orchestrator's header. Percent only. Below Warn, with the guard
// off, or for a workspace that does not use the account, nothing shows.
import { Link } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { AlertTriangleIcon, ArrowLeftRightIcon, GaugeIcon, PauseIcon } from "lucide-react";
import { Badge } from "../../components/ui/badge";
import { useActiveWorkspaceId, useThreadWorkspaceId } from "../featuresStore";
import { headerChip, type ChipKind } from "./logic";
import { useUsageGuard } from "./store";

const icons: Record<ChipKind, typeof GaugeIcon> = {
  warn: GaugeIcon,
  stop: PauseIcon,
  switch: ArrowLeftRightIcon,
  unknown: AlertTriangleIcon,
};

export function UsageChip({ thread }: { thread: ScopedThreadRef }) {
  const status = useUsageGuard(thread.environmentId);
  const active = useActiveWorkspaceId();
  const workspaceId = useThreadWorkspaceId(thread, active) ?? "personal";
  const chip = headerChip(status, workspaceId);
  if (!chip) return null;
  const Icon = icons[chip.kind];
  return (
    <Badge
      size="sm"
      variant={chip.kind === "stop" ? "error" : chip.kind === "switch" ? "info" : "warning"}
      data-usage-chip={chip.kind}
      render={<Link to="/settings/banneret" hash="usage-guard" />}
    >
      <Icon aria-hidden />
      {chip.text}
    </Badge>
  );
}

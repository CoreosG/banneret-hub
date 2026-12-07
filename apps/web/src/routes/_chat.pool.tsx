import { WorkspaceFeaturePage, useActiveWorkspaceId } from "../banneret/featuresStore";
import { createFileRoute } from "@tanstack/react-router";

import { PoolPage } from "../banneret/PoolPage";

export const Route = createFileRoute("/_chat/pool")({
  validateSearch: (search: Record<string, unknown>): { taskId?: string } =>
    typeof search.taskId === "string" ? { taskId: search.taskId } : {},
  component: function PoolRoute() {
    const { taskId } = Route.useSearch();
    const active = useActiveWorkspaceId();
    if (active === null) return <PoolPage />;
    return (
      <WorkspaceFeaturePage feature="sharedMachines">
        <PoolPage taskId={taskId} />
      </WorkspaceFeaturePage>
    );
  },
});

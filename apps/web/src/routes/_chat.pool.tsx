import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { createFileRoute } from "@tanstack/react-router";

import { PoolPage } from "../banneret/PoolPage";

export const Route = createFileRoute("/_chat/pool")({
  validateSearch: (search: Record<string, unknown>): { taskId?: string } =>
    typeof search.taskId === "string" ? { taskId: search.taskId } : {},
  component: function PoolRoute() {
    const { taskId } = Route.useSearch();
    return (
      <WorkspaceFeaturePage feature="sharedMachines">
        <PoolPage taskId={taskId} />
      </WorkspaceFeaturePage>
    );
  },
});

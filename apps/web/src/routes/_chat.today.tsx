import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { TodayPage } from "../banneret/TodayPage";

export const Route = createFileRoute("/_chat/today")({
  component: () => (
    <WorkspaceFeaturePage feature="today">
      <TodayPage />
    </WorkspaceFeaturePage>
  ),
});

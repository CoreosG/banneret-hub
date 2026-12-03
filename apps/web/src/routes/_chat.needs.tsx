import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { createFileRoute } from "@tanstack/react-router";

import { NeedsPage } from "../banneret/NeedsPage";

export const Route = createFileRoute("/_chat/needs")({
  component: () => (
    <WorkspaceFeaturePage feature="needsYou">
      <NeedsPage />
    </WorkspaceFeaturePage>
  ),
});

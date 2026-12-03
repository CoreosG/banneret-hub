import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { createFileRoute } from "@tanstack/react-router";

import { FeedActivityPage } from "../banneret/FeedActivityPage";

export const Route = createFileRoute("/_chat/feed")({
  component: () => (
    <WorkspaceFeaturePage feature="feed">
      <FeedActivityPage />
    </WorkspaceFeaturePage>
  ),
});

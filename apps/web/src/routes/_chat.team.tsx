import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { TeamPage } from "../banneret/TeamPage";

export const Route = createFileRoute("/_chat/team")({
  component: () => (
    <WorkspaceFeaturePage feature="teamOffice">
      <TeamPage />
    </WorkspaceFeaturePage>
  ),
});

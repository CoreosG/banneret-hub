import { createFileRoute } from "@tanstack/react-router";
import { SetupSyncSettings } from "../banneret/setupSync/Settings";

export const Route = createFileRoute("/_chat/settings/agent-setup-sync")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { syncProject?: string; syncDetails?: boolean } => ({
    ...(typeof search.syncProject === "string" ? { syncProject: search.syncProject } : {}),
    ...(search.syncDetails === true ? { syncDetails: true } : {}),
  }),
  component: SetupSyncSettings,
});

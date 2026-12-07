import { createFileRoute } from "@tanstack/react-router";
import { MemoryPreferences } from "../banneret/MemorySettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function MemorySettingsPage() {
  return (
    <SettingsPageContainer>
      <MemoryPreferences />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/memory")({ component: MemorySettingsPage });

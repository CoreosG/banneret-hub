import { createFileRoute } from "@tanstack/react-router";
import { InstructionsGroup } from "../banneret/InstructionsGroup";
import { MemoryPreferences } from "../banneret/MemorySettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function MemorySettingsPage() {
  return (
    <SettingsPageContainer>
      <InstructionsGroup />
      <MemoryPreferences />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/memory")({ component: MemorySettingsPage });

import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { InfoIcon } from "lucide-react";

import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { threadHasStarted } from "../lib/chatThreadActions";
import type { ProviderInstanceEntry } from "../providerInstances";

// The provider-adapters PRD defines this list until the integration registry is available.
const supportedDrivers: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "cursor",
  "opencode",
  "antigravity",
]);

const DismissedDrivers = Schema.Array(Schema.String);
const noDismissals: ReadonlyArray<string> = [];

const unavailableFeatures = [
  "Company servers",
  "Protection from duplicate company servers",
  "Answer turns for asks and reviews",
  "Activity in the team view",
  "Hub guards for provider tools",
];

function integrationPrompt(driver: ProviderDriverKind) {
  const checker = "node packages/banneret-plugin-kit/checker/cli.mjs";
  return [
    `Add a Banneret Hub provider profile and hook translation for the driver ${driver}.`,
    "Follow docs/banneret/provider-profiles.md and docs/hub/prd/PRD-PLUG-provider-adapters.md.",
    "Use the provider’s documented instructions and hook behavior. Keep the existing guard and approval rules.",
    "Work in the repository with fixtures and leave local provider setup and files alone.",
    "From the Hub repository, start from the profile template and validate the resulting profile:",
    `${checker} --print-profile ${driver}`,
    `${checker} --profile profile.json`,
    "Open a pull request in my fork or in the public Banneret Hub fork with the changes and check results.",
  ].join("\n");
}

async function copyIntegrationPrompt(driver: ProviderDriverKind) {
  try {
    await writeTextToClipboard(integrationPrompt(driver));
    toastManager.add({ type: "success", title: "Integration prompt copied" });
  } catch {
    toastManager.add({ type: "error", title: "Couldn’t copy the integration prompt" });
  }
}

export function useProviderNotices(
  { routeThreadRef, activeThread, activeThreadRuns, multipleModelSelections }: ChatComposerProps,
  selectedProvider: ProviderInstanceEntry | undefined,
  providerEntries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ComposerBannerStackItem> {
  const [dismissed, setDismissed] = useLocalStorage(
    `banneret.provider-notice.${JSON.stringify([routeThreadRef.environmentId, routeThreadRef.threadId])}`,
    noDismissals,
    DismissedDrivers,
  );
  const lastRun = activeThreadRuns.findLast(
    (run) => run.status !== "rolled_back" && run.startedAt !== null,
  );
  const previousInstance =
    lastRun?.providerInstanceId ??
    (threadHasStarted(activeThread) ? activeThread?.modelSelection.instanceId : undefined);
  const previousDriver = providerEntries.find(
    (provider) => provider.instanceId === previousInstance,
  )?.driverKind;
  const targets = multipleModelSelections
    ? providerEntries.filter(
        (provider) =>
          provider.enabled &&
          provider.isAvailable &&
          multipleModelSelections.some((selection) => selection.instanceId === provider.instanceId),
      )
    : selectedProvider
      ? [selectedProvider]
      : [];

  const notices = new Map<ProviderDriverKind, ComposerBannerStackItem>();
  for (const provider of targets) {
    const driver = provider.driverKind;
    if (
      supportedDrivers.has(driver) ||
      (!multipleModelSelections && driver === previousDriver) ||
      dismissed.includes(driver) ||
      notices.has(driver)
    ) {
      continue;
    }
    const label = PROVIDER_DISPLAY_NAMES[driver] ?? provider.displayName;
    notices.set(driver, {
      id: `banneret-unsupported-provider-${driver}`,
      variant: "info",
      icon: <InfoIcon />,
      title: `${label} isn’t integrated with Banneret Hub`,
      children: (
        <ComposerBanner.Body className="pb-2 pe-2 text-muted-foreground">
          <p>Unavailable in this thread</p>
          <ul className="flex flex-wrap gap-x-2 gap-y-1">
            {unavailableFeatures.map((feature) => (
              <li key={feature} className="ms-4 list-disc">
                {feature}
              </li>
            ))}
          </ul>
        </ComposerBanner.Body>
      ),
      actions: (
        <Button size="xs" variant="ghost" onClick={() => void copyIntegrationPrompt(driver)}>
          Copy integration prompt
        </Button>
      ),
      dismissLabel: "Dismiss provider notice",
      onDismiss: () => setDismissed((drivers) => [...new Set([...drivers, driver])]),
    });
  }
  return [...notices.values()];
}

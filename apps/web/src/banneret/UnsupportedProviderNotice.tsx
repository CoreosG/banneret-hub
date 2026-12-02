import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { InfoIcon } from "lucide-react";
import { create } from "zustand";
import { providerIntegration } from "../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";

import { resolveComposerProviderSelection } from "../components/ChatView.logic";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { threadHasStarted } from "../lib/chatThreadActions";
import type { ProviderInstanceEntry } from "../providerInstances";

const DismissedDrivers = Schema.Array(Schema.String);
const noDismissals: ReadonlyArray<string> = [];
const useInMemoryDismissals = create<Readonly<Record<string, ReadonlyArray<string>>>>(() => ({}));

const unavailableFeatures = [
  "Company servers",
  "Protection from duplicate company servers",
  "Answering questions and review requests from other agents",
  "Showing this agent's activity in the team view",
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
  {
    routeThreadRef,
    activeThread,
    activeThreadRuns,
    activeThreadModelSelection,
    activeProjectDefaultModelSelection,
    composerDraftTarget,
    lockedProvider,
    multipleModelSelections,
  }: ChatComposerProps,
  selectedProvider: ProviderInstanceEntry | undefined,
  providerEntries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ComposerBannerStackItem> {
  const storageKey = `banneret.provider-notice.${JSON.stringify([routeThreadRef.environmentId, routeThreadRef.threadId])}`;
  const [storedDismissals, persistDismissals] = useLocalStorage(
    storageKey,
    noDismissals,
    DismissedDrivers,
  );
  const inMemoryDismissals = useInMemoryDismissals(
    (dismissals) => dismissals[storageKey] ?? noDismissals,
  );
  const threadStarted = threadHasStarted(activeThread);
  const handoffTargetId = useComposerDraftStore((store) => {
    if (lockedProvider !== null || !threadStarted) return null;
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.modelSelectionExplicit === true ? draft.activeProvider : null;
  });
  // ChatView keeps its selection locked to the runtime driver during a pending handoff.
  const selectedTarget = handoffTargetId
    ? resolveComposerProviderSelection({
        entries: providerEntries,
        candidateInstanceIds: [
          handoffTargetId,
          activeThread?.runtime?.providerInstanceId,
          activeThreadModelSelection?.instanceId,
          activeProjectDefaultModelSelection?.instanceId,
        ],
        lockedProvider: null,
        lockedInstanceId: null,
      }).selectedProviderEntry
    : selectedProvider;
  const lastRun = activeThreadRuns.findLast(
    (run) => run.status !== "rolled_back" && run.startedAt !== null,
  );
  const previousInstance =
    lastRun?.providerInstanceId ??
    (threadStarted ? activeThread?.modelSelection.instanceId : undefined);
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
    : selectedTarget
      ? [selectedTarget]
      : [];

  const notices = new Map<ProviderDriverKind, ComposerBannerStackItem>();
  for (const provider of targets) {
    const driver = provider.driverKind;
    const integration = providerIntegration(driver);
    if (
      integration === "supported" ||
      (!multipleModelSelections && driver === previousDriver) ||
      inMemoryDismissals.includes(driver) ||
      storedDismissals.includes(driver) ||
      notices.has(driver)
    ) {
      continue;
    }
    const label = PROVIDER_DISPLAY_NAMES[driver] ?? provider.displayName;
    notices.set(driver, {
      id: `banneret-unsupported-provider-${driver}`,
      variant: "info",
      icon: <InfoIcon />,
      title:
        integration === "partial"
          ? `${label} has limited Hub support`
          : `${label} isn’t integrated with Banneret Hub`,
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
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Copy integration prompt for ${label}`}
          onClick={() => void copyIntegrationPrompt(driver)}
        >
          Copy integration prompt
        </Button>
      ),
      dismissLabel: `Dismiss ${label} provider notice`,
      onDismiss: () => {
        const previous = useInMemoryDismissals.getState()[storageKey] ?? noDismissals;
        const next = [...previous, driver];
        useInMemoryDismissals.setState({ [storageKey]: next });
        persistDismissals((drivers) => [...new Set([...drivers, ...next])]);
      },
    });
  }
  return [...notices.values()];
}

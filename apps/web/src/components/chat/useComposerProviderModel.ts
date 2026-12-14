import { claudeHoldText, useWorkspaceClaude } from "../../banneret/useWorkspaceClaude";
import {
  type DraftId,
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
} from "../../composerDraftStore";
import { draftModelSelectionApplies } from "../../lib/chatThreadActions";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  ProviderDriverKind,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { type UnifiedSettings } from "@t3tools/contracts/settings";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import { resolveComposerProviderSelection } from "../ChatView.logic";

const NO_PROVIDER_MODELS: ServerProvider["models"] = [];

/**
 * The provider instances the composer offers, which one is selected, and the model and options
 * the draft resolves to on it. The draft store is read first so every derivation follows the only
 * hook here; in the composer body they would straddle its later hooks and lose their cache.
 */
export function useComposerProviderModel(
  input: Omit<Parameters<typeof resolveComposerProviderSelection>[0], "entries"> & {
    readonly environmentId: EnvironmentId;
    readonly providerStatuses: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly activeProjectId: ProjectId | null;
    readonly threadRef: ScopedThreadRef | DraftId;
    readonly threadModelSelection: ModelSelection | null | undefined;
    readonly projectModelSelection: ModelSelection | null | undefined;
    readonly promptInjectionState: ReturnType<typeof getComposerPromptInjectionState>;
    readonly threadStarted: boolean;
  },
) {
  const {
    providerStatuses,
    settings,
    activeProjectId,
    threadRef,
    threadModelSelection,
    projectModelSelection,
    promptInjectionState,
    candidateInstanceIds,
    lockedProvider,
    lockedInstanceId,
    threadStarted,
  } = input;
  const draftModelState = useComposerDraftModelState(threadRef);
  const providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry> = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProjectId,
  );
  const draftChoice = draftModelSelectionApplies(draftModelState, threadStarted)
    ? draftModelState.activeProvider
    : null;
  // Resolve the same fallback the picker displays, including drafts with no provider yet.
  const base = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [draftChoice, ...candidateInstanceIds],
    lockedProvider,
    lockedInstanceId,
  });
  const requested = base.selectedProviderEntry?.instanceId ?? base.requestedInstanceId;
  const candidate = providerStatuses.find((p) => p.instanceId === requested);
  // A draft can inherit a provider without the user choosing it.
  const implicit =
    typeof threadRef === "string" && !threadStarted && !draftModelState?.modelSelectionExplicit;
  const claude = useWorkspaceClaude({
    environmentId: input.environmentId,
    target: threadRef,
    projectId: activeProjectId,
    instanceId:
      candidate?.driver === "claudeAgent" ||
      lockedProvider === "claudeAgent" ||
      requested === "claudeAgent"
        ? (requested ?? undefined)
        : undefined,
    implicit,
    model:
      !draftChoice && threadModelSelection?.instanceId === requested
        ? threadModelSelection?.model
        : undefined,
    checkedAt: candidate?.checkedAt,
    previousId: typeof threadRef === "string" ? undefined : threadModelSelection?.instanceId,
  });
  const selection =
    implicit && claude?.instanceId && claude.instanceId !== requested
      ? resolveComposerProviderSelection({
          entries: providerInstanceEntries,
          candidateInstanceIds: [claude.instanceId],
          lockedProvider,
          lockedInstanceId,
        })
      : base;
  const selectedInstanceId =
    selection.selectedProviderEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId;
  const selectedProvider: ProviderDriverKind =
    selection.selectedProviderEntry?.driverKind ?? selection.requestedDriverKind;
  const modelState = deriveEffectiveComposerModelState({
    draft: draftModelState,
    threadStarted,
    providers: providerStatuses,
    selectedProvider,
    selectedInstanceId,
    requestedInstanceId: selection.requestedInstanceId,
    threadModelSelection,
    projectModelSelection,
    settings,
  });
  const selectedProviderModels = selection.selectedProviderEntry?.models ?? NO_PROVIDER_MODELS;
  const composerProviderState = getComposerProviderState({
    provider: selectedProvider,
    model: modelState.selectedModel,
    models: selectedProviderModels,
    promptInjectionState,
    modelOptions: modelState.modelOptions?.[selectedInstanceId],
  });
  return {
    providerInstanceEntries,
    claudeHold: claudeHoldText(claude, providerInstanceEntries),
    claudePreview: claude,
    ...selection,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions: modelState.modelOptions,
    selectedModel: modelState.selectedModel,
    composerProviderState,
  };
}

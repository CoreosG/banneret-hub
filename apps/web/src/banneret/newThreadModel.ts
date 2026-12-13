// Banneret Hub: the model a new thread starts with when nobody names one.
// The server bundles this file too, so it may import only modules with no React or DOM.
import type { ModelSelection, ProjectId, ServerProvider, ServerSettings } from "@t3tools/contracts";
import { readCustomModelEntries, resolveSelectableModel } from "@t3tools/shared/model";
import {
  type LegacyProjectSettingsFields,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { sortModelsForProviderInstance } from "../modelOrdering.ts";
import {
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  resolveSelectableProviderInstanceEntry,
} from "../providerInstances.ts";

/**
 * The providers that can start a thread: those the automatic pick would take, minus signed-out ones.
 * Some signed-out providers report only a warning, which that pick lets through.
 */
function usableProviders(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
  projectId: ProjectId,
): ReadonlyArray<ServerProvider> {
  const usable = new Set(
    providerInstanceEntriesFor(providers, settings, projectId)
      .filter(
        (entry) =>
          entry.snapshot.auth.status !== "unauthenticated" &&
          resolveSelectableProviderInstanceEntry([entry], undefined),
      )
      .map((entry) => entry.instanceId),
  );
  return providers.filter((provider) => usable.has(provider.instanceId));
}

/**
 * What Settings shows as "selected automatically": T3's pick, moved to a visible model when the
 * person hid that one. Settings gets there through `modelSelection.ts`, which needs the browser.
 */
function automaticModel(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
  projectId: ProjectId | null,
): ModelSelection | null {
  const picked = resolveProjectDefaultProviderModelSelection(providers, settings, projectId);
  const provider = providers.find((entry) => entry.instanceId === picked?.instanceId);
  if (!picked || !provider) return picked;
  const config = settings.providerInstances[picked.instanceId]?.config as
    | { customModels?: unknown }
    | undefined;
  const builtIn = provider.models.filter((model) => !model.isCustom);
  const custom = readCustomModelEntries(config?.customModels)
    .filter((model) => !builtIn.some((entry) => entry.slug === model.slug))
    .map((model) => ({ slug: model.slug, name: model.name, isDefault: false }));
  const preferences = settings.providerModelPreferences?.[picked.instanceId];
  const visible = sortModelsForProviderInstance(
    [...builtIn.filter((model) => !preferences?.hiddenModels.includes(model.slug)), ...custom],
    { modelOrder: preferences?.modelOrder ?? [] },
  );
  const model =
    resolveSelectableModel(provider.driver, picked.model, visible) ??
    visible.find((entry) => entry.isDefault)?.slug ??
    visible[0]?.slug;
  return model ? { ...picked, model } : picked;
}

interface NewThreadModelInput {
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The machine's settings, before project overrides. */
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly project?: LegacyProjectSettingsFields | undefined;
  readonly now: number;
}

/**
 * The saved default for the project or the machine, else the automatic pick; then the saved
 * fallback when that model's usage window is used up. A saved choice counts only while its
 * provider can run. The selection is null when no provider that can run has a model.
 * `defaultSelection` is the pick before the usage fallback, and `fallback` says why it was left.
 */
export function resolveNewThreadModelWithFallback(input: NewThreadModelInput) {
  const { projectId, now } = input;
  const { settings } = resolveProjectSettings(input.settings, projectId, input.project);
  const providers = usableProviders(input.providers, settings, projectId);
  const configured = settings.defaultModelSelection?.instanceId;
  const claude =
    configured &&
    (configured === "claudeAgent" ||
      settings.providerInstances[configured]?.driver === "claudeAgent" ||
      input.providers.some((p) => p.instanceId === configured && p.driver === "claudeAgent"));
  // Keep Claude intent for the workspace binding, but an empty usable catalog cannot start work.
  const saved =
    (claude && providers.length > 0) ||
    providers.some((provider) => provider.instanceId === settings.defaultModelSelection?.instanceId)
      ? settings.defaultModelSelection
      : null;
  const defaultSelection = saved ?? automaticModel(providers, settings, projectId);
  return {
    ...resolveNewThreadModelSelection({
      defaultSelection,
      fallbackSelection: settings.fallbackModelSelection,
      providers,
      settings,
      projectId,
      now,
    }),
    defaultSelection,
  };
}

/** The model alone, for a caller that has nothing to say about a fallback. */
export function resolveNewThreadModel(input: NewThreadModelInput): ModelSelection | null {
  return resolveNewThreadModelWithFallback(input).selection;
}

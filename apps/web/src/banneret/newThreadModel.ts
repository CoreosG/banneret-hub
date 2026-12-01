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
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances.ts";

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

/**
 * The saved default for the project or the machine, else the automatic pick; then the saved
 * fallback when that model's usage window is used up. Null when there is no model at all.
 */
export function resolveNewThreadModel(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The machine's settings, before project overrides. */
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly project?: LegacyProjectSettingsFields | undefined;
  readonly now: number;
}): ModelSelection | null {
  const { providers, projectId, now } = input;
  const { settings } = resolveProjectSettings(input.settings, projectId, input.project);
  return resolveNewThreadModelSelection({
    defaultSelection:
      settings.defaultModelSelection ?? automaticModel(providers, settings, projectId),
    fallbackSelection: settings.fallbackModelSelection,
    providers,
    settings,
    projectId,
    now,
  }).selection;
}

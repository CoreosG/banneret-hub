import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  fallbackTextGenerationModelSelection,
  isModelSelectionProviderEnabled,
} from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";

import {
  applyPendingScopedWrites,
  pendingScopedWritesAtom,
} from "../components/settings/scopedSettings";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";

const key = "textGenerationModelSelection";

/**
 * When the built-in text generation model cannot run, the server hands out the model it falls
 * back to (serverSettings.ts, fallbackTextGenerationProvider); nobody chose it, so it is shown as
 * the built-in default. A fallback narrowed by an administrator's provider limits is not recognised.
 */
function standIn(settings: ServerSettings) {
  return fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
}

export function withDefaultStandIn(settings: ServerSettings): ServerSettings {
  const builtIn = DEFAULT_SERVER_SETTINGS[key];
  if (isModelSelectionProviderEnabled(settings, builtIn)) return settings;
  const fallback = standIn(settings);
  return fallback !== null && Equal.equals(settings[key], fallback)
    ? { ...settings, [key]: builtIn }
    : settings;
}

/**
 * What a setting's built-in default really resolves to here: the text generation model's is the
 * stand-in model while the built-in one cannot run, so the "Default" row names the model in use.
 */
export function builtInDefault<K extends keyof ServerSettings>(
  settings: ServerSettings,
  name: K,
): ServerSettings[K] {
  const builtIn = DEFAULT_SERVER_SETTINGS[name];
  if (name !== key || isModelSelectionProviderEnabled(settings, DEFAULT_SERVER_SETTINGS[key]))
    return builtIn;
  return (standIn(settings) ?? builtIn) as ServerSettings[K];
}

/**
 * The settings scope a row describes its source from. It shows the writes still on their way to
 * the server, as the row's control and reset button already do, so a reset reads "Built-in
 * default" at once rather than once the server's push lands.
 */
export function useLiveSettingsScope() {
  const context = useOptionalSettingsScope();
  const writes = useAtomValue(pendingScopedWritesAtom);
  if (context === null) return null;
  const connectedEnvironments = applyPendingScopedWrites(context.connectedEnvironments, writes).map(
    (environment) => {
      const config = environment.serverConfig;
      if (config === null) return environment;
      const settings = withDefaultStandIn(config.settings);
      return settings === config.settings
        ? environment
        : { ...environment, serverConfig: { ...config, settings } };
    },
  );
  return { ...context, connectedEnvironments };
}

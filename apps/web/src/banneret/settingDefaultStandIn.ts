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
export function withDefaultStandIn(settings: ServerSettings): ServerSettings {
  const builtIn = DEFAULT_SERVER_SETTINGS[key];
  if (isModelSelectionProviderEnabled(settings, builtIn)) return settings;
  const fallback = fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
  return fallback !== null && Equal.equals(settings[key], fallback)
    ? { ...settings, [key]: builtIn }
    : settings;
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

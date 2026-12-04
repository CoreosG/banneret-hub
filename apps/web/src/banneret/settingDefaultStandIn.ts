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

/**
 * Whether an environment's value stands in for the built-in default rather than being set there.
 * When the built-in text generation model cannot run, the server hands out the model it falls
 * back to (serverSettings.ts, fallbackTextGenerationProvider); nobody chose it, so it is still the
 * default. A fallback narrowed by an administrator's provider limits is not recognised here.
 */
export function isDefaultStandIn(settings: ServerSettings, key: keyof ServerSettings): boolean {
  if (key !== "textGenerationModelSelection") return false;
  const builtIn = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
  if (isModelSelectionProviderEnabled(settings, builtIn)) return false;
  const fallback = fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
  return fallback !== null && Equal.equals(settings.textGenerationModelSelection, fallback);
}

/** Whether the environment's value was set there: not the built-in default, nor its stand-in. */
export const isSetOnEnvironment = (settings: ServerSettings, key: keyof ServerSettings) =>
  !Equal.equals(settings[key], DEFAULT_SERVER_SETTINGS[key]) && !isDefaultStandIn(settings, key);

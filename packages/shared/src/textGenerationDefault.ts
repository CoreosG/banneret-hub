import {
  type ModelSelection,
  ProviderDriverKind,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  fallbackTextGenerationModelSelection,
  isModelSelectionProviderEnabled,
} from "./serverSettings.ts";

/** Whether a driver may run: a managed policy's driver allow-list, or `() => true` with none. */
export type DriverAllowed = (driver: ProviderDriverKind) => boolean;

/**
 * Whether the selection's provider can run: enabled, and its driver allowed. The server and the
 * client both decide it here, so a built-in default shown as in use is one the server uses.
 */
export function textGenerationRuns(
  settings: ServerSettings,
  selection: ModelSelection,
  isDriverAllowed: DriverAllowed = () => true,
): boolean {
  return (
    isModelSelectionProviderEnabled(settings, selection) &&
    isDriverAllowed(
      settings.providerInstances[selection.instanceId]?.driver ??
        ProviderDriverKind.make(selection.instanceId),
    )
  );
}

/** The model the server falls back to when the text generation model cannot run; null when none can. */
export function textGenerationFallback(
  settings: ServerSettings,
  isDriverAllowed: DriverAllowed = () => true,
): ModelSelection | null {
  return fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      // A default instance id can be configured with another driver.
      isDriverAllowed(settings.providerInstances[instanceId]?.driver ?? driver) &&
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
}

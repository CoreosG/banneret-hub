import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  isManagedDriverAllowed,
  type ManagedPolicySummary,
  ProviderDriverKind,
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

type DriverAllowed = (driver: ProviderDriverKind) => boolean;
const anyDriver: DriverAllowed = () => true;
/** The administrator's driver limits each stand-in copy of the settings was made under. */
const limitsOf = new WeakMap<ServerSettings, DriverAllowed>();

/**
 * The server's own test (serverSettings.ts, resolveTextGenerationProvider): the built-in model
 * runs only while its provider is enabled and its driver is allowed by the managed policy.
 */
function builtInRuns(settings: ServerSettings, isDriverAllowed: DriverAllowed) {
  const builtIn = DEFAULT_SERVER_SETTINGS[key];
  return (
    isModelSelectionProviderEnabled(settings, builtIn) &&
    isDriverAllowed(
      settings.providerInstances[builtIn.instanceId]?.driver ??
        ProviderDriverKind.make(builtIn.instanceId),
    )
  );
}

/** The model the server falls back to (serverSettings.ts, fallbackTextGenerationProvider). */
function standIn(settings: ServerSettings, isDriverAllowed: DriverAllowed) {
  return fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      isDriverAllowed(settings.providerInstances[instanceId]?.driver ?? driver) &&
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
}

/**
 * When the built-in text generation model cannot run, the server hands out the model it falls
 * back to; nobody chose it, so it is shown as the built-in default. `policy` is the environment's
 * managed policy: its driver limits count as the server counts them.
 */
export function withDefaultStandIn(
  settings: ServerSettings,
  policy?: ManagedPolicySummary,
): ServerSettings {
  const isDriverAllowed: DriverAllowed = (driver) => isManagedDriverAllowed(policy, driver);
  const limited = policy?.limits?.providers?.allowedDrivers !== undefined;
  const fallback = builtInRuns(settings, isDriverAllowed)
    ? null
    : standIn(settings, isDriverAllowed);
  const stoodIn = fallback !== null && Equal.equals(settings[key], fallback);
  if (!stoodIn && !limited) return settings;
  const result = stoodIn ? { ...settings, [key]: DEFAULT_SERVER_SETTINGS[key] } : { ...settings };
  if (limited) limitsOf.set(result, isDriverAllowed);
  return result;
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
  const isDriverAllowed = limitsOf.get(settings) ?? anyDriver;
  if (name !== key || builtInRuns(settings, isDriverAllowed)) return builtIn;
  return (standIn(settings, isDriverAllowed) ?? builtIn) as ServerSettings[K];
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
      const settings = withDefaultStandIn(config.settings, config.managedPolicy);
      return settings === config.settings
        ? environment
        : { ...environment, serverConfig: { ...config, settings } };
    },
  );
  return { ...context, connectedEnvironments };
}

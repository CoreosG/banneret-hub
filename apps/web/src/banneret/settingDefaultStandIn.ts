import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  isManagedDriverAllowed,
  type ManagedPolicySummary,
  PROJECT_FILE_BACKED_SETTINGS,
  type ProjectFileBackedSettingKey,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  type DriverAllowed,
  textGenerationRuns,
  textGenerationFallback,
} from "@t3tools/shared/textGenerationDefault";
import * as Equal from "effect/Equal";

import {
  applyPendingScopedWrites,
  pendingScopedWritesAtom,
} from "../components/settings/scopedSettings";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";

const key = "textGenerationModelSelection";

const anyDriver: DriverAllowed = () => true;
/** The administrator's driver limits each stand-in copy of the settings was made under. */
const limitsOf = new WeakMap<ServerSettings, DriverAllowed>();

/** The server's own test, shared with it: the built-in model runs while it can run at all. */
const builtInRuns = (settings: ServerSettings, isDriverAllowed: DriverAllowed) =>
  textGenerationRuns(settings, DEFAULT_SERVER_SETTINGS[key], isDriverAllowed);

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
    : textGenerationFallback(settings, isDriverAllowed);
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
function builtInDefault(settings: ServerSettings, name: keyof ServerSettings, builtIn: unknown) {
  const isDriverAllowed = limitsOf.get(settings) ?? anyDriver;
  if (name !== key || builtInRuns(settings, isDriverAllowed)) return builtIn;
  return textGenerationFallback(settings, isDriverAllowed) ?? builtIn;
}

/**
 * A setting's built-in default: a file-backed one comes from the resolver, any other is `fallback`, the
 * schema's own default as the layers read it, except the text generation model's stand-in.
 */
export function settingBuiltIn(
  settings: ServerSettings,
  name: keyof ServerSettings,
  fallback: unknown,
): unknown {
  return Object.hasOwn(PROJECT_FILE_BACKED_SETTINGS, name)
    ? PROJECT_FILE_BACKED_SETTINGS[name as ProjectFileBackedSettingKey].builtIn
    : builtInDefault(settings, name, fallback);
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

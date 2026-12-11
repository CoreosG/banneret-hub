// Banneret Hub: whether the desktop app's local server is one it did not start. A server the app
// starts always reports `desktop-managed`, so a primary that reports anything else is another.
import type { ServerConfig } from "@t3tools/contracts";

import { isLocalEnvironmentDisabled } from "../localEnvironment";

interface AttachedServer {
  /** The background service, or another server such as `banneret serve`. */
  readonly service: boolean;
  readonly version: string;
}

type ServerEnvironment = Pick<ServerConfig, "environment">;

export const attachedServerOf = (config: ServerEnvironment | null): AttachedServer | null => {
  if (window.desktopBridge === undefined || config === null) return null;
  const { capabilities, serverVersion } = config.environment;
  if (capabilities.serverSelfUpdate === "desktop-managed") return null;
  return { service: capabilities.serverSelfUpdate === "boot-service", version: serverVersion };
};

/** Network and Tailscale controls change only a server this app starts itself. */
export const ownsBackend = (config: ServerEnvironment | null): boolean =>
  !isLocalEnvironmentDisabled() && attachedServerOf(config) === null;

/**
 * Settings' rows for this computer's backends. WSL is a second backend the app runs itself, so
 * its row stays when the local server is one the app did not start.
 */
export const localBackendRows = (
  canManage: boolean,
  config: ServerEnvironment | null,
): { readonly network: "controls" | "disabled" | null; readonly wsl: boolean } => {
  if (!canManage) return { network: null, wsl: false };
  const desktop = window.desktopBridge !== undefined;
  return { network: desktop && ownsBackend(config) ? "controls" : "disabled", wsl: desktop };
};

interface EnvironmentEntry {
  readonly entry: { readonly target: { readonly _tag: string } };
  readonly serverConfig: ServerEnvironment | null;
}

/** The app neither restarts nor updates this one: it updates like any other machine. */
export const isAttachedPrimary = (environment: EnvironmentEntry): boolean =>
  environment.entry.target._tag === "PrimaryConnectionTarget" &&
  attachedServerOf(environment.serverConfig) !== null;

/**
 * For a release track switch: how many servers reinstalling this app restarts, and whether
 * there is any whose database must allow it.
 */
export const localSwitchInventory = (
  environments: ReadonlyArray<EnvironmentEntry>,
): readonly [backendCount: number, hostsServers: boolean] => {
  const listed = window.desktopBridge?.getLocalEnvironmentBootstraps().length ?? 0;
  const enabled = !isLocalEnvironmentDisabled();
  if (!environments.some(isAttachedPrimary)) return [listed, enabled];
  const own = Math.max(listed - 1, 0);
  return [own, enabled && own > 0];
};

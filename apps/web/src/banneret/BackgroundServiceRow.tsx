// Banneret Hub: in Settings, Environments, says when the desktop app uses a server it did not
// start. A server the app starts always reports `desktop-managed`, so anything else is another.
import type { ServerConfig } from "@t3tools/contracts";

import { SettingsRow } from "../components/settings/settingsLayout";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { usePrimaryEnvironment } from "../state/environments";

interface AttachedServer {
  /** The background service, or another server such as `banneret serve`. */
  readonly service: boolean;
  readonly version: string;
}

type ServerEnvironment = Pick<ServerConfig, "environment">;

const attachedServerOf = (config: ServerEnvironment | null): AttachedServer | null => {
  if (window.desktopBridge === undefined || config === null) return null;
  const { capabilities, serverVersion } = config.environment;
  if (capabilities.serverSelfUpdate === "desktop-managed") return null;
  return { service: capabilities.serverSelfUpdate === "boot-service", version: serverVersion };
};

/** Network, Tailscale and WSL controls change only a server this app starts itself. */
export const ownsBackend = (config: ServerEnvironment | null): boolean =>
  !isLocalEnvironmentDisabled() && attachedServerOf(config) === null;

export function BackgroundServiceRow() {
  const primary = usePrimaryEnvironment();
  const attached = isLocalEnvironmentDisabled()
    ? null
    : attachedServerOf(primary?.serverConfig ?? null);
  if (primary === null || attached === null) return null;
  const connected = primary.connection.phase === "connected";
  return (
    <SettingsRow
      id="background-service"
      title={
        attached.service
          ? "Using the background service"
          : "Using a server already running on this computer"
      }
      description={
        !connected
          ? `Not connected. It was running version ${attached.version}.`
          : attached.service
            ? `Version ${attached.version}. App updates do not restart it. It updates like any other machine.`
            : `Version ${attached.version}. This app did not start it and does not stop it.`
      }
    />
  );
}

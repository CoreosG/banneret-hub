// Banneret Hub: in Settings, Environments, says when the desktop app uses a server it did not
// start. Also the page's entry for the cross-workspace grants list.
import { SettingsRow } from "../components/settings/settingsLayout";
import { CrossWorkspaceAccess } from "./CrossWorkspaceAccess";
import { PairedDevices } from "./PairedDevices";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { usePrimaryEnvironment } from "../state/environments";
import { attachedServerOf } from "./attachedServer";

export { ownsBackend } from "./attachedServer";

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

/** What follows the connection lists in Settings: devices still to confirm, and cross-workspace grants. */
export function PeerGrants() {
  return (
    <>
      <PairedDevices />
      <CrossWorkspaceAccess />
    </>
  );
}

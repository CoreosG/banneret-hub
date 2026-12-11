// Banneret Hub: in Settings, Environments, says when the desktop app uses a server it did not
// start. Also the page's entry for the cross-workspace grants list.
import { SettingsRow } from "../components/settings/settingsLayout";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { usePrimaryEnvironment } from "../state/environments";
import { attachedServerOf } from "./attachedServer";
import { CrossWorkspaceAccess } from "./CrossWorkspaceAccess";
import { PersonalPoolSettingsEntry } from "./PersonalPoolSettings";

export { localBackendRows } from "./attachedServer";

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

// The Environments page mounts these Hub-owned sections together.
export function PeerGrants() {
  return (
    <>
      <PersonalPoolSettingsEntry />
      <CrossWorkspaceAccess />
    </>
  );
}

export { AccessDevices } from "./PairedDevices";

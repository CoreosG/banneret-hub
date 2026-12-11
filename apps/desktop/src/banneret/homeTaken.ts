// Banneret Hub: the app's own server exits when another server took the home while it was
// starting, most often the background service coming up beside the app. Starting the app again
// goes through the attach, which waits for that server and uses it.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";

/** Quits and starts the app again, without the app link it was opened with. */
export const relaunchApp = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const appLinkPrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}:`;
  const processArguments = yield* HostProcess.Arguments;
  yield* electronApp.relaunch({
    execPath: yield* HostProcess.ExecutablePath,
    args: processArguments.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix)),
  });
  yield* electronApp.quit;
});

/** False when starting again would not attach, so the caller explains instead. */
export const relaunchToAttach = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const settings = yield* (yield* DesktopAppSettings.DesktopAppSettings).get;
  // Neither of these attaches.
  if (environment.isDevelopment || (settings.wslOnly && settings.wslBackendEnabled)) return false;
  // A free home means the server refused for another reason, such as an older service that
  // holds no lock. Starting again would only repeat it.
  if (yield* DesktopHomeOwner.awaitHomeOwnershipRelease()) return false;
  yield* relaunchApp;
  return true;
});

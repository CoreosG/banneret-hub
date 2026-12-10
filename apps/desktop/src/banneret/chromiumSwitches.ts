// Banneret Hub: platform Chromium switches.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

// Chromium reads only one --disable-features switch, so add to the value already there.
const disableFeature = (feature: string) => {
  const { commandLine } = Electron.app;
  const current = commandLine.getSwitchValue("disable-features");
  const disabled = new Set(current.split(",").filter(Boolean));
  disabled.add(feature);
  commandLine.appendSwitch("disable-features", [...disabled].join(","));
};

// These switches must be set before Electron is ready.
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "darwin") {
      // On macOS Chromium reads its "<app> Safe Storage" keychain item the first time anything is encrypted, and an
      // ad hoc signed build is a new app to the keychain after each update, which asks for the login password.
      Electron.app.commandLine.appendSwitch("use-mock-keychain");
      // Chromium 152 can trap on an invalid soft navigation timestamp (crbug.com/585428860).
      // Drop this switch once the bundled Chromium skips that timestamp instead.
      disableFeature("SoftNavigationDetection");
    }
    if (platform === "win32") {
      // Windows occlusion detection can mark a visible background window hidden, which leaves
      // the UI stale until the next input.
      disableFeature("CalculateNativeWinOcclusion");
    }
  }),
);

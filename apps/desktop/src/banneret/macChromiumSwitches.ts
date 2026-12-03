// Banneret Hub: on macOS Chromium reads its "<app> Safe Storage" keychain item the first time anything is encrypted
// (Electron safeStorage, which the Clerk token store uses). An ad hoc signed build is a new app to the keychain after
// each update, which asks for the login password. The switch makes Chromium use a fixed mock key instead.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

// These switches must be set before Electron is ready.
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "darwin") {
      const { commandLine } = Electron.app;
      commandLine.appendSwitch("use-mock-keychain");
      // Chromium 152 can trap on an invalid soft navigation timestamp (crbug.com/585428860).
      // Drop this switch once the bundled Chromium skips that timestamp instead.
      const current = commandLine.getSwitchValue("disable-features");
      const disabled = new Set(current.split(",").filter(Boolean));
      disabled.add("SoftNavigationDetection");
      commandLine.appendSwitch("disable-features", [...disabled].join(","));
    }
  }),
);

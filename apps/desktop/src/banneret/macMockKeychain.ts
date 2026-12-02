// Banneret Hub: on macOS Chromium reads its "<app> Safe Storage" keychain item the first time anything is encrypted
// (Electron safeStorage, which the Clerk token store uses). An ad hoc signed build is a new app to the keychain after
// each update, which asks for the login password. The switch makes Chromium use a fixed mock key instead.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

/**
 * Built before Electron is ready, so the switch is in place before the first encryption. `main.ts` must keep it the
 * outermost layer, so that it is built before any other.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "darwin") {
      Electron.app.commandLine.appendSwitch("use-mock-keychain");
    }
  }),
);

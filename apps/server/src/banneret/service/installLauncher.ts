import type * as Effect from "effect/Effect";

import { offerPathOnFirstRun } from "./firstRun.ts";
import { offerPathSetup, terminalPrompt } from "./pathOffer.ts";

export { launcherName as name, launcherNames as names } from "./launcherNames.ts";

import { POSIX_INSTALLER_URL, WINDOWS_INSTALLER_URL } from "./installerUrls.ts";

export const installScript = (windows: boolean) =>
  windows ? `irm ${WINDOWS_INSTALLER_URL} | iex` : `curl -fsSL ${POSIX_INSTALLER_URL} | sh`;

export const firstRun = <E, R>({ foreground }: { foreground: Effect.Effect<boolean, E, R> }) =>
  offerPathOnFirstRun(terminalPrompt(foreground));

export const offerPath = <E, R>(
  installed: Parameters<typeof offerPathSetup>[0],
  foreground: Effect.Effect<boolean, E, R>,
) => offerPathSetup(installed, terminalPrompt(foreground));

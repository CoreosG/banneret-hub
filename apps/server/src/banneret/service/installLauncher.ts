import type * as Effect from "effect/Effect";

import { offerPathOnFirstRun } from "./firstRun.ts";
import { offerPathSetup, terminalPrompt } from "./pathOffer.ts";

export { launcherName as name, launcherNames as names } from "./launcherNames.ts";

const release = "https://github.com/CoreosG/banneret-hub/releases/latest/download";

export const installScript = (windows: boolean) =>
  windows ? `irm ${release}/install.ps1 | iex` : `curl -fsSL ${release}/install.sh | sh`;

export const firstRun = <E, R>({ foreground }: { foreground: Effect.Effect<boolean, E, R> }) =>
  offerPathOnFirstRun(terminalPrompt(foreground));

export const offerPath = <E, R>(
  installed: Parameters<typeof offerPathSetup>[0],
  foreground: Effect.Effect<boolean, E, R>,
) => offerPathSetup(installed, terminalPrompt(foreground));

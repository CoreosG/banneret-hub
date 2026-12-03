export const POSIX_CLI = "banneret";

export const launcherNameForPlatform = (platform: NodeJS.Platform) =>
  platform === "win32" ? "banneret.cmd" : POSIX_CLI;
export const cliNames = (windows: boolean) =>
  windows ? [launcherNameForPlatform("win32"), "banneret.exe"] : [POSIX_CLI];

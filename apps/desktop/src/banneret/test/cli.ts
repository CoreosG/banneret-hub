export const POSIX_CLI = "t3";

export const launcherNameForPlatform = (platform: NodeJS.Platform) =>
  platform === "win32" ? "t3.cmd" : POSIX_CLI;
export const cliNames = (windows: boolean) =>
  windows ? [launcherNameForPlatform("win32"), "t3.exe"] : [POSIX_CLI];

export const POSIX_LAUNCHER = "banneret";
export const WINDOWS_LAUNCHER = "banneret.cmd";

export const launcherName = (windows: boolean) => (windows ? WINDOWS_LAUNCHER : POSIX_LAUNCHER);
export const launcherNames = (windows: boolean) =>
  windows ? [WINDOWS_LAUNCHER, "banneret.exe"] : [POSIX_LAUNCHER];

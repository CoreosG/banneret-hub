export const POSIX_LAUNCHER = "t3";
export const WINDOWS_LAUNCHER = "t3.cmd";
export const launcherName = (windows: boolean) => (windows ? WINDOWS_LAUNCHER : POSIX_LAUNCHER);
export const launcherNames = (windows: boolean) =>
  windows ? [WINDOWS_LAUNCHER, "t3.exe"] : [POSIX_LAUNCHER];

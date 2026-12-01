// Banneret Hub: the per-user `RunOnce` entry that `service stop` writes on Windows, so the next
// sign-in enables the task again. Windows deletes such an entry before it runs it, so only an
// entry that still exists says the service will start by itself.
import type { BootServiceStep } from "../../cloud/bootService.ts";

export const WINDOWS_RUN_ONCE_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
export const WINDOWS_RUN_ONCE_VALUE = "BanneretHubServiceStart";

export const windowsRegPath = (systemRoot: string) => `${systemRoot}\\System32\\reg.exe`;

/** `reg.exe` arguments for the entry. */
export const runOnceArgs = (verb: "query" | "delete") => [
  verb,
  WINDOWS_RUN_ONCE_KEY,
  "/v",
  WINDOWS_RUN_ONCE_VALUE,
  ...(verb === "delete" ? ["/f"] : []),
];

/** Part of removing the service. Fails when there is no entry, which is fine. */
export const forgetStartAtSignIn = (systemRoot: string): BootServiceStep => ({
  step: "removing the start at the next sign-in",
  command: windowsRegPath(systemRoot),
  args: runOnceArgs("delete"),
  optional: true,
});

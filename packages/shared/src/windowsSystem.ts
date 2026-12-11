// Effect-free so the standalone service launcher can use it.

/** Windows system tools are run by absolute path, independent of PATH and the working directory. */
export const windowsSystem32Path = (env: NodeJS.ProcessEnv, executable: string) =>
  `${env.SystemRoot || env.SYSTEMROOT || env.windir || String.raw`C:\Windows`}\\System32\\${executable}`;

export const windowsPowerShellPath = (env: NodeJS.ProcessEnv) =>
  windowsSystem32Path(env, String.raw`WindowsPowerShell\v1.0\powershell.exe`);

/** The variable PowerShell 7 sets for itself and every child, which Windows PowerShell 5.1 trips on. */
export const POWERSHELL_MODULE_PATH_VARIABLE = "PSModulePath";

/**
 * The environment a child running `command` should get. Windows PowerShell 5.1 inherits
 * PowerShell 7's module path from any process PowerShell 7 started, then loads 7's modules and
 * cannot find commands such as Get-CimInstance, Add-Type or Get-FileHash. Without the variable,
 * 5.1 builds its own default path. Any other program gets `env` unchanged.
 */
export const windowsPowerShellEnvironment = <Value>(
  command: string,
  // Generic over the values, because a spawn's env may also hold redacted ones.
  env: Readonly<Record<string, Value>>,
): Record<string, Value> => {
  const program = command.split(/[\\/]/u).at(-1)?.toLowerCase();
  if (program !== "powershell.exe" && program !== "powershell") return env;
  // Windows names are case-insensitive, so any spelling of the key is the same variable.
  const dropped = POWERSHELL_MODULE_PATH_VARIABLE.toUpperCase();
  return Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== dropped));
};

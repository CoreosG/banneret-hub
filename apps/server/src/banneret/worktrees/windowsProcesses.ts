// oxlint-disable effecttsgo/node-builtin-import -- reads the OS process table, which has no Effect service.
// Banneret Hub: the Windows half of the "is a process inside this folder?" check. "Inside" means a
// process's working directory or executable is in it, or its command line names it. Windows lists
// no open files, and has no supported API for another process's working directory, so that one is
// read from the process's own memory, as process viewers do.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import {
  windowsPowerShellEnvironment,
  windowsPowerShellPath,
  windowsSystem32Path,
} from "@t3tools/shared/windowsSystem";

/**
 * `[BanneretCwd]::Of(pid)`, or null for a process this user may not read. The offsets are those of
 * the PEB and its process parameters; a 32-bit process on 64-bit Windows keeps its own pair.
 */
export const WINDOWS_CWD_TYPE = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class BanneretCwd {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, byte[] info, int length, out int returned);

  static byte[] Read(IntPtr process, long address, int count) {
    byte[] buffer = new byte[count];
    IntPtr read;
    if (!ReadProcessMemory(process, new IntPtr(address), buffer, new IntPtr(count), out read)) throw new InvalidOperationException();
    return buffer;
  }

  public static string Of(int pid) {
    // PROCESS_QUERY_INFORMATION and PROCESS_VM_READ.
    IntPtr process = OpenProcess(0x0410, false, pid);
    if (process == IntPtr.Zero) return null;
    try {
      int returned;
      byte[] wow = new byte[8];
      if (NtQueryInformationProcess(process, 26, wow, 8, out returned) != 0) return null;
      long peb32 = BitConverter.ToInt64(wow, 0);
      if (peb32 != 0) {
        long parameters32 = BitConverter.ToUInt32(Read(process, peb32 + 0x10, 4), 0);
        byte[] text32 = Read(process, parameters32 + 0x24, 8);
        return Encoding.Unicode.GetString(Read(process, BitConverter.ToUInt32(text32, 4), BitConverter.ToUInt16(text32, 0)));
      }
      byte[] basic = new byte[48];
      if (NtQueryInformationProcess(process, 0, basic, 48, out returned) != 0) return null;
      long parameters = BitConverter.ToInt64(Read(process, BitConverter.ToInt64(basic, 8) + 0x20, 8), 0);
      byte[] text = Read(process, parameters + 0x38, 16);
      return Encoding.Unicode.GetString(Read(process, BitConverter.ToInt64(text, 8), BitConverter.ToUInt16(text, 0)));
    } catch (InvalidOperationException) {
      return null;
    } finally {
      CloseHandle(process);
    }
  }
}
'@`;

// One line per process: pid, name, working directory, executable, command line. Reading our own
// working directory first proves the offsets still hold; if they do not, the check fails.
const LIST_PROCESSES = `${WINDOWS_CWD_TYPE}
if (([string][BanneretCwd]::Of($PID)).TrimEnd('\\') -ne [Environment]::CurrentDirectory.TrimEnd('\\')) {
  throw 'working directories cannot be read'
}
foreach ($process in Get-CimInstance Win32_Process) {
  if ($process.ProcessId -eq $PID) { continue }
  $fields = $process.ProcessId, $process.Name, [BanneretCwd]::Of($process.ProcessId), $process.ExecutablePath, $process.CommandLine
  ($fields | ForEach-Object { ([string]$_) -replace '[\\t\\r\\n]', ' ' }) -join [char]9
}`;

export const listWindowsProcesses = async () => {
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  const powershell = windowsPowerShellPath(process.env);
  const { stdout } = await run(
    powershell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", LIST_PROCESSES],
    {
      env: windowsPowerShellEnvironment(powershell, process.env),
      // Outside any worktree, so the check never finds itself.
      cwd: windowsSystem32Path(process.env, ""),
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return stdout;
};

const normalize = (path: string) => path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();

const isInside = (folder: string, path: string) =>
  path === folder || path.startsWith(`${folder}\\`);

// The folder as a whole path or its start, so `worktree-2` does not count as `worktree`.
const names = (commandLine: string, folder: string) => {
  for (let at = commandLine.indexOf(folder); at !== -1; at = commandLine.indexOf(folder, at + 1)) {
    if (/^(?:$|[\\\s"';,])/.test(commandLine.slice(at + folder.length))) return true;
  }
  return false;
};

/** The first listed process inside `folder`, `null` for none, `undefined` if nothing was listed. */
export function findWindowsProcess(folder: string, listing: string, selfPid: number) {
  const root = normalize(folder);
  let listed = false;
  for (const line of listing.split(/\r?\n/)) {
    const [pid, name, cwd = "", executable = "", commandLine = ""] = line.split("\t");
    if (!pid || !/^\d+$/.test(pid)) continue;
    listed = true;
    if (Number(pid) === selfPid) continue;
    if (
      [cwd, executable].some((path) => path !== "" && isInside(root, normalize(path))) ||
      names(commandLine.replaceAll("/", "\\").toLowerCase(), root)
    ) {
      return `${name || "process"}, pid ${pid}`;
    }
  }
  return listed ? null : undefined;
}

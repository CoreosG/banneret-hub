// oxlint-disable effecttsgo/node-builtin-import -- reads the OS process table, which has no Effect service.
// Banneret Hub: is a running process inside this folder? "Inside" means its working directory, its
// executable or an open file. Every doubt answers "unknown", and callers keep the worktree.
// The check only reads. On Windows it is off unless turned on: see `processInside`.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { findWindowsProcess, listWindowsProcesses } from "./windowsProcesses.ts";

export type ProcessCheck =
  | { readonly kind: "none" }
  | { readonly kind: "inside"; readonly detail: string }
  | { readonly kind: "unknown"; readonly detail: string };

export interface ProcessProbe {
  readonly platform: string;
  readonly selfPid: number;
  readonly procRoot: string;
  /** macOS: `lsof` field output for this user's processes. */
  readonly lsof: () => Promise<string>;
  readonly windowsCheck: boolean;
  /** Windows: one tab-separated line per process. */
  readonly windowsProcesses: () => Promise<string>;
}

const none: ProcessCheck = { kind: "none" };
const unknown = (detail: string): ProcessCheck => ({ kind: "unknown", detail });

const runLsof = async () => {
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  // The C locale makes lsof escape every byte above ASCII, whatever locale the server runs in.
  const env = { ...process.env, LC_ALL: "C" };
  const options = { env, timeout: 30_000, maxBuffer: 128 * 1024 * 1024 };
  try {
    return (
      await run("lsof", ["-n", "-P", "-w", "-F", "pcn", "-u", `${process.getuid?.()}`], options)
    ).stdout;
  } catch (error) {
    // lsof exits 1 when it could not list every file, after printing the rest.
    const failed = error as { code?: unknown; killed?: boolean; stdout?: string };
    if (failed.code === 1 && failed.killed !== true && failed.stdout) return failed.stdout;
    throw error;
  }
};

const systemProbe = (platform: string): ProcessProbe => ({
  platform,
  selfPid: process.pid,
  procRoot: "/proc",
  lsof: runLsof,
  windowsCheck: process.env.BANNERET_WINDOWS_PROCESS_CHECK === "1",
  windowsProcesses: listWindowsProcesses,
});

const contains = (folder: string, target: string, foldCase: boolean) => {
  const [root, path] = foldCase ? [folder.toLowerCase(), target.toLowerCase()] : [folder, target];
  return path === root || path.startsWith(`${root}/`);
};

async function checkProc(folder: string, probe: ProcessProbe): Promise<ProcessCheck> {
  const names = await NodeFSP.readdir(probe.procRoot);
  const pids = names.filter((name) => /^\d+$/.test(name) && Number(name) !== probe.selfPid);
  if (!names.includes("self") && pids.length === 0) return unknown("the process list is empty");
  const link = (path: string) => NodeFSP.readlink(path).catch(() => null);
  for (const pid of pids) {
    const base = NodePath.join(probe.procRoot, pid);
    // Another user's process, or one that just exited, cannot be read.
    const descriptors = await NodeFSP.readdir(NodePath.join(base, "fd")).catch(() => []);
    const targets = await Promise.all([
      link(NodePath.join(base, "cwd")),
      link(NodePath.join(base, "exe")),
      ...descriptors.map((fd) => link(NodePath.join(base, "fd", fd))),
    ]);
    if (targets.some((target) => target !== null && contains(folder, target, false))) {
      const name = await NodeFSP.readFile(NodePath.join(base, "comm"), "utf8").then(
        (text) => text.trim(),
        () => "process",
      );
      return { kind: "inside", detail: `${name}, pid ${pid}` };
    }
  }
  return none;
}

/** lsof writes an escaped byte as `\xNN` and a backslash as `\\`. */
const lsofName = (value: string) =>
  value.replace(/(?:\\x[0-9a-f]{2})+|\\\\/g, (escaped) =>
    escaped === "\\\\" ? "\\" : Buffer.from(escaped.replaceAll("\\x", ""), "hex").toString(),
  );

async function checkLsof(folder: string, probe: ProcessProbe): Promise<ProcessCheck> {
  const output = await probe.lsof();
  let pid = "";
  let name = "";
  let listed = false;
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") {
      pid = value;
      name = "process";
      listed = true;
    } else if (line[0] === "c") name = value;
    // The default macOS volume ignores case.
    else if (
      line[0] === "n" &&
      Number(pid) !== probe.selfPid &&
      contains(folder, lsofName(value), true)
    )
      return { kind: "inside", detail: `${name}, pid ${pid}` };
  }
  return listed ? none : unknown("lsof listed no process");
}

async function checkWindows(folder: string, probe: ProcessProbe): Promise<ProcessCheck> {
  const found = findWindowsProcess(folder, await probe.windowsProcesses(), probe.selfPid);
  if (found === undefined) return unknown("no process was listed");
  return found === null ? none : { kind: "inside", detail: found };
}

/**
 * On Windows the check runs only with `BANNERET_WINDOWS_PROCESS_CHECK=1` in the server's
 * environment, because it reads other processes' memory, which antivirus and anti-cheat software
 * may object to. Without it the answer is "none", and callers' thread, session and terminal checks
 * apply. Moving the folder to see whether Windows refuses would put the worktree itself at risk.
 */
export async function processInside(
  folder: string,
  platform: string,
  overrides: Partial<ProcessProbe> = {},
): Promise<ProcessCheck> {
  const probe = { ...systemProbe(platform), ...overrides };
  if (probe.platform === "win32" && !probe.windowsCheck) return none;
  try {
    const real = await NodeFSP.realpath(folder);
    if (probe.platform === "linux") return await checkProc(real, probe);
    if (probe.platform === "darwin") return await checkLsof(real, probe);
    if (probe.platform === "win32") return await checkWindows(real, probe);
    return unknown(`processes cannot be listed on ${probe.platform}`);
  } catch (error) {
    return unknown(error instanceof Error ? error.message.split("\n")[0]! : "the check failed");
  }
}

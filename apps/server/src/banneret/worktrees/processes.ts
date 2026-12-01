// @effect-diagnostics nodeBuiltinImport:off - reads the OS process table, which has no Effect service.
// Banneret Hub: is a running process inside this folder? "Inside" means its working directory, its
// executable or an open file. Every doubt answers "unknown", and callers keep the worktree.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";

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
  /** Windows: the folder rename that a program inside the folder makes fail. */
  readonly rename: (from: string, to: string) => Promise<void>;
}

const none: ProcessCheck = { kind: "none" };
const unknown = (detail: string): ProcessCheck => ({ kind: "unknown", detail });

const runLsof = async () => {
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  const options = { timeout: 30_000, maxBuffer: 128 * 1024 * 1024 };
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
  rename: (from, to) => NodeFSP.rename(from, to),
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
    else if (line[0] === "n" && Number(pid) !== probe.selfPid && contains(folder, value, true))
      return { kind: "inside", detail: `${name}, pid ${pid}` };
  }
  return listed ? none : unknown("lsof listed no process");
}

/**
 * Windows shows no other process's working directory, but refuses to rename a folder that holds
 * one or any open file. Rename it aside and straight back.
 */
async function checkRename(folder: string, probe: ProcessProbe): Promise<ProcessCheck> {
  const aside = `${folder}.t3-process-probe`;
  if (await NodeFSP.lstat(aside).catch(() => null)) return unknown(`${aside} already exists`);
  try {
    await probe.rename(folder, aside);
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "EBUSY" || code === "EPERM" || code === "EACCES"
      ? { kind: "inside", detail: "a program holds the folder open" }
      : unknown(`the folder could not be probed (${code ?? "unknown error"})`);
  }
  for (let attempt = 1; ; attempt++) {
    try {
      await probe.rename(aside, folder);
      return none;
    } catch {
      if (attempt === 20) return unknown(`rename ${aside} back to ${folder} by hand`);
      await NodeTimersPromises.setTimeout(250);
    }
  }
}

export async function processInside(
  folder: string,
  platform: string,
  overrides: Partial<ProcessProbe> = {},
): Promise<ProcessCheck> {
  const probe = { ...systemProbe(platform), ...overrides };
  try {
    const real = await NodeFSP.realpath(folder);
    if (probe.platform === "linux") return await checkProc(real, probe);
    if (probe.platform === "darwin") return await checkLsof(real, probe);
    if (probe.platform === "win32") return await checkRename(real, probe);
    return unknown(`processes cannot be listed on ${probe.platform}`);
  } catch (error) {
    return unknown(error instanceof Error ? error.message.split("\n")[0]! : "the check failed");
  }
}

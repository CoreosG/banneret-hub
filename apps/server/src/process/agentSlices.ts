// oxlint-disable effecttsgo/node-builtin-import -- slice names hash the state folder.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

/** Holds every agent slice; processes directly in it are never stopped by a server start. */
export const AGENT_SLICE = "app-t3code-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
export const AGENTS_PARENT_SLICE = "app-t3code.slice";
// Low weights yield CPU and disk to the server under contention, where the user manager
// has those controllers: current systemd delegates cpu, rarely io. TasksMax keeps agents
// below logind's 33% per-user task limit, leaving forks for the server.
export const AGENTS_PARENT_PROPERTIES = ["CPUWeight=10", "IOWeight=10", "TasksMax=25%"];

export function stateDirHash(stateDir: string): string {
  return NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
}

export function ownedAgentSlice(stateDir: string): string {
  return `app-t3code-agents-${stateDirHash(stateDir)}.slice`;
}

const GiB = 1024 ** 3;

/**
 * Agents leave about 6 GB free before throttling and 4 GB before an OOM kill (at
 * least half and three quarters of RAM go to agents) so the server and sshd keep
 * working. Without swap, MemoryHigh stalls every agent and never reaches the kill.
 */
export function agentSliceMemoryLimits(totalBytes: number, hasSwap: boolean) {
  return {
    high: hasSwap ? Math.max(totalBytes - 6 * GiB, Math.floor(totalBytes / 2)) : "infinity",
    max: Math.max(totalBytes - 4 * GiB, Math.floor(totalBytes * 0.75)),
  };
}

// An unreadable meminfo keeps the throttle, as before swap was checked.
export const readHasSwap = (fileSystem: FileSystem.FileSystem) =>
  fileSystem.readFileString("/proc/meminfo").pipe(
    Effect.map((text) => /^SwapTotal:\s*0 kB$/m.exec(text) === null),
    Effect.orElseSucceed(() => true),
  );

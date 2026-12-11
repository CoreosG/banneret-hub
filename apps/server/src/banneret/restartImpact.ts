// Banneret Hub: what a restart or update of this server would stop
// (PRD-MACH-restart-keeps-background-jobs R5). Read from live state each time, and null when any
// part of the count fails, because an unread machine must not look idle.
import {
  ThreadId,
  type BanneretRestartImpactResult,
  type BanneretRestartKind,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import { ServiceLauncherClient } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessLauncher from "../process/ProcessLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";
import { providerProcessGroup } from "../resourceTelemetry/Model.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { publicThread } from "./chat/recipeSetupPrivacy.ts";
import { CgroupRoot, jobFiles, listJobs } from "./jobs/Jobs.ts";

// Under the 3 s a linked machine gets to answer.
const COUNT_TIMEOUT = "2 seconds";
const JOBS_TIMEOUT = "1 second";
const TITLE_LIMIT = 10;

type RestartPath = "unit-restart" | "launcher-swap";

interface AgentProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  readonly command: string;
  readonly threadId?: string | undefined;
}

/**
 * Where this restart's "other processes" are found (R5's table). With agent scopes the next server
 * start stops them either way. Without, a launcher swap leaves them running except on Windows,
 * where their survival is untested.
 */
export function otherProcessSource(
  platform: NodeJS.Platform,
  scoped: boolean,
  path: RestartPath,
): "scopes" | "tree" | "none" {
  if (scoped) return "scopes";
  return path === "launcher-swap" && platform !== "win32" ? "none" : "tree";
}

const isProvider = (process: AgentProcess) =>
  providerProcessGroup(process.name, process.command) !== undefined;

/** `seed` and every process below it that `joins`. */
function withDescendants(
  processes: ReadonlyArray<AgentProcess>,
  seed: Iterable<number>,
  joins: (process: AgentProcess) => boolean,
) {
  const found = new Set(seed);
  let before: number;
  do {
    before = found.size;
    for (const process of processes) {
      if (found.has(process.ppid) && joins(process)) found.add(process.pid);
    }
  } while (found.size > before);
  return found;
}

/**
 * Members of the agent scopes, less each agent's own CLI: what the server spawned, and the provider
 * binary that a CLI's launcher script starts.
 */
export function scopedOtherProcesses(
  members: ReadonlyArray<AgentProcess>,
  spawners: ReadonlySet<number>,
) {
  const spawned = members.filter((member) => spawners.has(member.ppid)).map((member) => member.pid);
  const clis = withDescendants(members, spawned, isProvider);
  return members.filter((member) => !clis.has(member.pid));
}

/**
 * Without scopes: what runs below an agent's CLI. Terminal shells and the server's own helpers are
 * not agent CLIs, so nothing below them is counted. Nor is the console host that Windows adds to a
 * console program.
 */
export function treeOtherProcesses(
  processes: ReadonlyArray<AgentProcess>,
  spawners: ReadonlySet<number>,
) {
  const spawned = processes
    .filter((process) => spawners.has(process.ppid) && isProvider(process))
    .map((process) => process.pid);
  const clis = withDescendants(processes, spawned, isProvider);
  const below = withDescendants(processes, clis, () => true);
  return processes.filter(
    (process) =>
      below.has(process.pid) &&
      !clis.has(process.pid) &&
      process.name.toLowerCase() !== "conhost.exe",
  );
}

/** `replies` and `terminalCommands` name the thread of each one. */
function countRestartImpact(work: {
  readonly replies: ReadonlyArray<string>;
  readonly terminalCommands: ReadonlyArray<string>;
  readonly otherProcesses: ReadonlyArray<Pick<AgentProcess, "threadId">>;
  readonly keptJobs: number;
}) {
  const threadIds = new Set([
    ...work.replies,
    ...work.terminalCommands,
    ...work.otherProcesses.flatMap(({ threadId }) => threadId ?? []),
  ]);
  return {
    threadIds,
    impact: {
      replies: work.replies.length,
      terminalCommands: work.terminalCommands.length,
      otherProcesses: work.otherProcesses.length,
      threads: threadIds.size,
      keptJobs: work.keptJobs,
    },
  };
}

class ProcessesUnreadable extends Schema.TaggedError<ProcessesUnreadable>()(
  "BanneretProcessesUnreadable",
  { message: Schema.String },
) {}

type RestartImpactHere = BanneretRestartImpactResult["here"];

interface CountOptions {
  /** For a caller that waits longer than a linked machine does. */
  readonly within?: Duration.Input;
  /** Told why, in one line, when the answer is null. */
  readonly onUnknown?: (reason: string) => void;
}

const makeCount = Effect.gen(function* () {
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService));
  const terminals = Option.getOrUndefined(
    yield* Effect.serviceOption(TerminalManager.TerminalManager),
  );
  const telemetry = Option.getOrUndefined(
    yield* Effect.serviceOption(ResourceTelemetry.ResourceTelemetry),
  );
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(ProviderSessionManagerV2));
  const config = yield* ServerConfig.ServerConfig;
  const agentScope = yield* AgentScope;
  const processLauncher = yield* ProcessLauncher.ProcessLauncher;
  const service = Option.getOrUndefined(yield* Effect.serviceOption(ServiceLauncherClient));
  const platform = yield* HostProcess.Platform;
  const cgroupRoot = yield* CgroupRoot;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // A host without these cannot count, which reads as unknown.
  if (!threads || !terminals || !telemetry || !sessions) {
    return (_restart: BanneretRestartKind): Effect.Effect<RestartImpactHere> =>
      Effect.succeed(null);
  }

  const readFile = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));

  // A process that exits while it is read is not counted.
  const readProcess = Effect.fnUntraced(function* (pid: number, threadId: string | undefined) {
    const stat = /^\d+ \((.*)\) (\S) (\d+) /s.exec(yield* readFile(`/proc/${pid}/stat`));
    if (stat === null || stat[2] === "Z") return [];
    const command = (yield* readFile(`/proc/${pid}/cmdline`)).replaceAll("\0", " ");
    return [{ pid, ppid: Number(stat[3]), name: stat[1]!, command, threadId }];
  });

  const readScope = Effect.fnUntraced(function* (scope: {
    readonly path: string;
    readonly threadId?: string | undefined;
  }) {
    const directory = path.join(cgroupRoot, scope.path);
    // A scope may hold child cgroups (rootless containers), each with its own member list.
    const entries = yield* fs
      .readDirectory(directory, { recursive: true })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const lists = yield* Effect.forEach(
      entries.filter((entry) => path.basename(entry) === "cgroup.procs"),
      (entry) => readFile(path.join(directory, entry)),
    );
    const pids = lists.flatMap((list) => list.split("\n").filter(Boolean).map(Number));
    return (yield* Effect.forEach(pids, (pid) => readProcess(pid, scope.threadId))).flat();
  });

  const otherProcesses = Effect.fnUntraced(function* (restartPath: RestartPath) {
    const agents = platform === "linux" ? yield* agentScope.controlGroups : undefined;
    const source = otherProcessSource(platform, agents !== undefined, restartPath);
    if (source === "none") return [];
    const helper = yield* processLauncher.currentPid;
    const spawners = new Set([process.pid, ...(helper === undefined ? [] : [helper])]);
    if (agents !== undefined) {
      const members = yield* Effect.forEach(
        // The preview browser is the server's own, not something an agent started.
        agents.scopes.filter((scope) => scope.agent !== "preview-browser"),
        readScope,
      );
      return scopedOtherProcesses(members.flat(), spawners);
    }
    // The tree cannot tell a session's CLI from one the server runs to check its provider, which
    // starts processes of its own. With no session open there are only those.
    if (!(yield* sessions.anyLive)) return [];
    const snapshot = yield* telemetry.refresh;
    const { status } = snapshot.health.native;
    if (status !== "healthy" && status !== "degraded") {
      return yield* new ProcessesUnreadable({ message: `The process monitor is ${status}.` });
    }
    return treeOtherProcesses(
      snapshot.processes
        .filter((entry) => entry.category === "server-child")
        .map((entry) => ({
          pid: entry.identity.pid,
          ppid: entry.ppid,
          name: entry.name,
          command: entry.command,
        })),
      spawners,
    );
  });

  // Only says what survives, so a failed read reports none rather than losing the whole count.
  const keptJobs = Effect.gen(function* () {
    const home = { baseDir: config.baseDir, stateDir: config.stateDir };
    if (!(yield* fs.exists((yield* jobFiles(home)).directory))) return 0;
    return (yield* listJobs(home)).filter((job) => job.running).length;
  }).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.timeout(JOBS_TIMEOUT),
    Effect.orElseSucceed(() => 0),
  );

  return (
    restart: BanneretRestartKind,
    { within = COUNT_TIMEOUT, onUnknown }: CountOptions = {},
  ): Effect.Effect<RestartImpactHere> =>
    Effect.gen(function* () {
      // All at once: in turn, a slow job list and a busy host's reads add up past the time limit.
      const [terminalList, others, index, kept] = yield* Effect.all(
        [
          terminals.listMetadata,
          // Only the background service's launcher can swap the server and stay up itself.
          otherProcesses(
            restart === "update" && service?.managed ? "launcher-swap" : "unit-restart",
          ),
          threads.listActiveShellIndex(),
          keptJobs,
        ],
        { concurrency: "unbounded" },
      );
      const terminalCommands = terminalList
        .filter((terminal) => terminal.status === "running" && terminal.hasRunningSubprocess)
        .map((terminal) => terminal.threadId);
      const live = index.flatMap((entry) => (entry.mayBeLive ? [entry.id] : []));
      const wanted = new Set([
        ...live,
        ...terminalCommands.map((id) => ThreadId.make(id)),
        ...others.flatMap(({ threadId }) => (threadId ? [ThreadId.make(threadId)] : [])),
      ]);
      const shells =
        wanted.size === 0
          ? []
          : (yield* threads.getShellSnapshot({ location: "active", threadIds: [...wanted] }))
              .threads;
      const { impact, threadIds } = countRestartImpact({
        replies: shells
          .filter((shell) => shell.activeRunId !== null || shell.activityRunStatus != null)
          .map((shell) => shell.id),
        terminalCommands,
        otherProcesses: others,
        keptJobs: kept,
      });
      return {
        ...impact,
        threadTitles: shells
          .filter((shell) => threadIds.has(shell.id) && publicThread(shell))
          .slice(0, TITLE_LIMIT)
          .map((shell) => shell.title),
      };
    }).pipe(
      Effect.timeout(within),
      Effect.tapError((error) => {
        onUnknown?.(
          Cause.isTimeoutError(error)
            ? `the server did not finish counting within ${Duration.format(Duration.fromInputUnsafe(within))}`
            : error.message,
        );
        return Effect.logWarning("Could not count what a restart would stop", error);
      }),
      Effect.orElseSucceed(() => null),
    );
});

export class RestartImpact extends Context.Reference<{
  readonly here: (
    restart: BanneretRestartKind,
    options?: CountOptions,
  ) => Effect.Effect<RestartImpactHere>;
}>("banneret/RestartImpact", { defaultValue: () => ({ here: () => Effect.succeed(null) }) }) {}

export const makeRestartImpact = Effect.map(makeCount, (here) => ({ here }));

export const layer = Layer.effect(RestartImpact, makeRestartImpact);

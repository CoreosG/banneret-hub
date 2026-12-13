// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-json-in-effect -- real processes, and thread times set against the real clock cleanup reads.
// Banneret Hub: real Git, real storage cleanup with its real guard, and the real janitor over
// temporary repositories. Threads, settings and the database are stand-ins. Nothing here reads
// or writes outside the test's own temporary folders.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ServerSettings,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@t3tools/contracts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerActivation } from "../../serverActivation.ts";
import * as Settings from "../../serverSettings.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as PendingSettleScripts from "../../orchestration-v2/PendingSettleScripts.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { make, SHIPPED_CLEANUP_RULES } from "./Janitor.ts";

const DAY_MS = 86_400_000;

/** Cleanup reads the real clock, so thread times are set relative to it. */
export const ago = (ms: number) => DateTime.makeUnsafe(Date.now() - ms);
export const daysAgo = (days: number) => ago(days * DAY_MS);

/** No settle script is queued or running. */
export const noPendingSettleScripts = PendingSettleScripts.PendingSettleScripts.of({
  has: () => false,
  track: () => (effect) => effect,
  unstarted: [],
  enqueue: () => Effect.void,
  settle: () => Effect.void,
});

export const worktreeTestLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-janitor-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

export function threadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  idleDays = 8,
): OrchestrationV2ThreadShell {
  const then = daysAgo(idleDays);
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Fix the upload",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: "feature",
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: then,
    updatedAt: then,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

/** A real process whose working directory is `cwd`. Stopped by its own handle when disposed. */
export const processIn = (cwd: string) =>
  Effect.acquireRelease(
    Effect.callback<NodeChildProcess.ChildProcess>((resume) => {
      const child = NodeChildProcess.spawn("sleep", ["300"], { cwd, stdio: "ignore" });
      child.once("spawn", () => resume(Effect.succeed(child)));
    }),
    (child) => stopProcess(child),
  );

export const stopProcess = (child: NodeChildProcess.ChildProcess) =>
  Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) return resume(Effect.void);
    child.once("exit", () => resume(Effect.void));
    child.kill("SIGKILL");
  });

export const janitorWorld = Effect.fn("test.janitorWorld")(function* (
  options: {
    /** False leaves the feature branch only local. */
    readonly pushed?: boolean;
    /** The worktree folder's name under the managed folder. */
    readonly name?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const temporary = (prefix: string) =>
    fs.makeTempDirectoryScoped({ prefix }).pipe(Effect.flatMap(fs.realPath));
  const repo = yield* temporary("janitor-repo-");
  const origin = yield* temporary("janitor-origin-");
  const command = (cwd: string, args: string[]) =>
    git.execute({ operation: "janitor-test", cwd, args }).pipe(Effect.map((r) => r.stdout));
  yield* command(origin, ["init", "--bare", "-b", "main"]);
  yield* command(repo, ["init", "-b", "main"]);
  yield* command(repo, ["config", "user.email", "janitor@example.test"]);
  yield* command(repo, ["config", "user.name", "Janitor test"]);
  yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
  yield* fs.writeFileString(`${repo}/.gitignore`, ".env\ndist/\n");
  yield* command(repo, ["add", "."]);
  yield* command(repo, ["commit", "-m", "initial"]);
  yield* command(repo, ["remote", "add", "origin", origin]);
  yield* command(repo, ["push", "-u", "origin", "main"]);
  yield* command(repo, ["remote", "set-head", "origin", "main"]);
  yield* fs.makeDirectory(config.worktreesDir, { recursive: true });
  // Native separators, as the server stores them: cleanup reports paths it has resolved.
  const worktree = NodePath.join(
    yield* fs.realPath(config.worktreesDir),
    options.name ?? "feature",
  );
  yield* command(repo, ["worktree", "add", "-b", "feature", worktree]);
  if (options.pushed ?? true) yield* command(worktree, ["push", "-u", "origin", "feature"]);

  let settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, ...SHIPPED_CLEANUP_RULES },
  };
  let threads = [threadShell({ worktreePath: worktree })];
  let deleted: OrchestrationV2ThreadShell[] = [];
  let liveSessionCwd: string | null = null;
  let terminals: TerminalSummary[] = [];
  let taskFolderRoot: string | null = null;
  let pullRequests: Record<string, GitManager.GitBranchPullRequest> = {};
  const gitCommands: string[][] = [];
  let beforeCommand: (args: ReadonlyArray<string>) => Effect.Effect<void, never> = () =>
    Effect.void;
  const activated = yield* Deferred.make<void>();

  const recordingGit: GitVcsDriver.GitVcsDriver["Service"] = {
    ...git,
    execute: (input) =>
      Effect.suspend(() => {
        gitCommands.push([...input.args]);
        return beforeCommand(input.args).pipe(Effect.andThen(git.execute(input)));
      }),
  };
  const sql = ((strings: TemplateStringsArray) =>
    Effect.sync(() => {
      const query = strings.join("");
      if (query.includes("retained_checkpoint_threads")) return [];
      if (query.includes("projection_provider_sessions"))
        return liveSessionCwd === null
          ? []
          : [
              {
                payload_json: JSON.stringify({
                  id: "session-1",
                  driver: "codex",
                  providerInstanceId: "codex",
                  status: "ready",
                  cwd: liveSessionCwd,
                  model: null,
                  capabilities: CodexProviderCapabilitiesV2,
                  createdAt: "2026-06-01T12:00:00.000Z",
                  updatedAt: "2026-06-01T12:00:00.000Z",
                  lastError: null,
                }),
              },
            ];
      if (query.includes("effect_outbox")) return [];
      if (query.includes("deleted_at IS NOT NULL"))
        return deleted.map((thread) => ({
          payload_json: JSON.stringify(thread),
          workspaceRoot: repo,
        }));
      if (query.includes('AS "worktreePath"')) return [{ worktreePath: worktree }];
      return [];
    })) as unknown as SqlClient.SqlClient;

  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, recordingGit),
      Effect.provideService(Settings.ServerSettingsService, {
        getSettings: Effect.sync(() => settings),
        subscribeChanges: Effect.succeed(Stream.empty),
      } as unknown as Settings.ServerSettingsService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        list: () => Effect.succeed([{ workspaceRoot: repo }]),
        listShells: () =>
          Effect.succeed([{ id: ProjectId.make("project-1"), workspaceRoot: repo }]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getShellSnapshot: () => Effect.sync(() => ({ threads, archivedThreads: [] })),
        getThreadWorktreePaths: () =>
          Effect.sync(() =>
            threads.flatMap((thread) =>
              thread.worktreePath === null
                ? []
                : [{ threadId: thread.id, worktreePath: thread.worktreePath }],
            ),
          ),
        getThreadShell: (id: ThreadId) =>
          Effect.sync(() => threads.find((thread) => thread.id === id) ?? null),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads: [] }),
        dispatch: () => Effect.succeed({ sequence: 0, storedEvents: [] }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(GitWorkflowService.GitWorkflowService, {
        currentBranch: (cwd: string) =>
          command(cwd, ["branch", "--show-current"]).pipe(Effect.map((out) => out.trim() || null)),
      } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive: () => Effect.succeed(true),
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.empty,
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(GitManager.GitManager, {
        invalidateStatus: () => Effect.void,
        branchPullRequest: (input: { branch: string }) =>
          Effect.sync(() => pullRequests[input.branch] ?? null),
      } as unknown as GitManager.GitManager["Service"]),
      Effect.provideService(TerminalManager.TerminalManager, {
        subscribeMetadata: (
          listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
        ) => listener({ type: "snapshot", terminals }).pipe(Effect.as(() => {})),
        listMetadata: Effect.sync(() => terminals),
      } as unknown as TerminalManager.TerminalManager["Service"]),
      // Never activated: only the sweeps a test asks for run.
      Effect.provideService(ServerActivation, Deferred.await(activated)),
      // One checkout, the worktree. Only its inspection runs: that is cleanup's own code.
      Effect.provideService(TaskFolders.TaskFolders, {
        find: () =>
          Effect.sync(() =>
            taskFolderRoot === null ? null : { root: taskFolderRoot, repositories: [] },
          ),
        remove: (input: Parameters<TaskFolders.TaskFolders["Service"]["remove"]>[0]) =>
          input.inspect!({ worktreePath: worktree, repositoryPath: repo } as never, "remove").pipe(
            Effect.map(({ keep }) =>
              keep === null
                ? { removed: [worktree], kept: [] }
                : { removed: [], kept: [{ path: worktree, reason: keep }] },
            ),
          ),
      } as unknown as TaskFolders.TaskFolders["Service"]),
      Effect.provideService(PendingSettleScripts.PendingSettleScripts, noPendingSettleScripts),
    );

  const cleanup = Context.get(
    yield* services(Layer.build(StorageCleanup.layer)),
    StorageCleanup.StorageCleanup,
  );
  const janitor = yield* services(make);

  return {
    fs,
    config,
    repo,
    origin,
    worktree,
    command,
    cleanup,
    janitor,
    gitCommands,
    temporary,
    /** One cleanup run; the report entry for the worktree. */
    sweep: cleanup.runNow.pipe(
      Effect.map((report) => report.entries.find((entry) => entry.path === worktree)),
    ),
    commit: (file: string, text: string, message = file) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(`${worktree}/${file}`, text);
        yield* command(worktree, ["add", "--", file]);
        yield* command(worktree, ["commit", "-m", message]);
      }),
    settings: () => settings,
    setSettings: (next: ServerSettings) => {
      settings = next;
    },
    setThreads: (next: typeof threads) => {
      threads = next;
    },
    setDeletedThreads: (next: typeof deleted) => {
      deleted = next;
    },
    setPullRequests: (next: typeof pullRequests) => {
      pullRequests = next;
    },
    setTerminals: (next: typeof terminals) => {
      terminals = next;
    },
    setTaskFolderRoot: (root: string) => {
      taskFolderRoot = root;
    },
    setLiveSessionCwd: (cwd: string | null) => {
      liveSessionCwd = cwd;
    },
    setBeforeCommand: (hook: typeof beforeCommand) => {
      beforeCommand = hook;
    },
    /** No Git command ever removed a worktree with --force. */
    forcedRemovals: () =>
      gitCommands.filter(
        (args) => args.includes("worktree") && args.includes("remove") && args.includes("--force"),
      ),
  };
});

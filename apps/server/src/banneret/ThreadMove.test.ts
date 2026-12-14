import { VerifiedInputAuthor } from "./messageProvenance.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  ProjectId,
  RunId,
  ThreadId,
  type RepositoryIdentity,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorDispatchError, OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import type { ThreadWorkspaceDestination } from "@t3tools/contracts";
import {
  layer as threadWorkspaceLayer,
  ThreadWorkspaceService,
} from "../project/ThreadWorkspaceService.ts";
import { layer as promotionGuard } from "./scratchPromotionGuard.ts";
import {
  departureForwarding,
  guardHandoffImport,
  importLayer,
  layer as handoffGuard,
} from "./handoffGuard.ts";
import { ThreadHandoff } from "../peer/handoff/ThreadHandoff.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as BanneretEnrolment from "./relay/Enrolment.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { selection as selectOrchestrator } from "./Orchestrator.ts";
import { designatedThreads, saveDesignations } from "./OrchestratorState.ts";
import {
  copy as copyThread,
  move as moveThread,
  plan as planThread,
  rpcHandlers,
} from "./ThreadMove.ts";
import { makeWorkspaceThreadListFilter } from "./workspaceThreadListFilter.ts";
import { makeScratchCreation } from "./scratchCreation.ts";
import {
  readScratchOwners,
  readScratchWorkspaceId,
  recordScratchOwner,
} from "./ScratchOwnership.ts";
import { moveHandler, orchestratorHandler } from "./agents/threadHandlers.ts";
import { movesAtTurnEnd } from "./agents/threadTools.ts";
import { layer as turnEndMovesLayer, TurnEndMoves } from "./agents/turnEndMoves.ts";
import * as Workspaces from "./Workspaces.ts";
import {
  trackThreadRelease,
  trackThreadTake,
  withThreadLeaseLock,
} from "./lease/ThreadLeaseOwnership.ts";
import { enrolledAs, ME, ref } from "./lease/leaseTracker.testkit.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { registerSensitiveCards } from "./sensitiveCards.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
  deviceConfirmation: true,
}));

const selection: typeof selectOrchestrator = (input, asker, session, expectedHolder) =>
  selectOrchestrator(input, asker ?? "person", session, expectedHolder);

const moveSession = { scopes: [AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope] };
const personMoveSession = { ...moveSession, verifiedPerson: Effect.succeed(true) };
const move = (input: Parameters<typeof moveThread>[0], session = moveSession) =>
  moveThread(input, session);
const plan = (input: Parameters<typeof planThread>[0], session = moveSession) =>
  planThread(input, session);
const copy = (
  input: Parameters<typeof copyThread>[0],
  asker?: "person" | "agent",
  session = moveSession,
) => copyThread(input, asker, session);
const companyWorkspaceId = "ent-0000000000000000";
const company = ProjectId.make("company-app");
const personal = ProjectId.make("personal-app");
const other = ProjectId.make("company-other");
const scratch = ProjectId.make("scratch");
const id = (name: string) => ThreadId.make(name);
const { relayOrigin } = ref;
const SETTLED_AT = DateTime.makeUnsafe("2026-11-20T10:00:00Z");

const shellOf = (projectId: ProjectId, root: string) =>
  ({
    id: projectId,
    title: projectId,
    workspaceRoot: root,
    deletedAt: null,
  }) as unknown as OrchestrationProjectShell;

interface Options {
  /** Threads that still have a run in progress. */
  readonly running?: ReadonlyArray<string>;
  /** Fail the second command of a move, to prove the folder goes back. */
  readonly failAdopt?: boolean;
  /** Every project asks new threads to work in a worktree. */
  readonly worktrees?: boolean;
  readonly repositoryIdentity?: (root: string) => RepositoryIdentity | null;
}

/** A company with one project, a Default project, and No project; threads change as commands run. */
function world(options: Options = {}) {
  const threads = new Map<string, OrchestrationV2ThreadShell>();
  const put = (
    name: string,
    projectId: ProjectId,
    patch: Partial<OrchestrationV2ThreadShell> = {},
  ) => threads.set(name, { ...liveThreadShell(id(name)), projectId, ...patch, status: "idle" });
  put("in-company", company);
  put("in-other", other);
  put("in-personal", personal);
  put("in-scratch", scratch, { worktreePath: "/scratch/f1" });
  put("in-worktree", company, { worktreePath: "/wt/feature", branch: "feature" });
  put("busy", company);
  const commands: Array<{ type: string; threadId?: string; [key: string]: unknown }> = [];
  const tasksMoved: Array<{ threadIds: ReadonlyArray<string>; projectId: string }> = [];
  const worktrees = { made: [] as Array<string>, removed: [] as Array<string> };
  /** The folders a setup script was started in. */
  const setupRuns: Array<string> = [];
  /** Scheduled tasks bound to a thread, and the project each points at. */
  const tasks: Array<{ threadId: string; projectId: string }> = [];
  const control = {
    failTasks: false,
    folders: 0,
    homes: 0,
    failReadback: false,
    promoted: false,
    moved: false,
    /** What `git status` says in a worktree. */
    worktreeStatus: "",
    /** Why the orchestrator refuses upstream's move command. */
    refuseMove: null as string | null,
    /** The last turn's checkpoint is still being saved. */
    savingCheckpoint: false,
    askedForCheckpoint: Deferred.makeUnsafe<void>(),
    setupExit: 0,
    /** A turn that has ended. */
    endedTurn: null as RunId | null,
    /** Runs right after a thread's project changes to the one it joins. */
    afterAdopt: Effect.void,
    /** When set, the thread.fork dispatch fails with this as the cause. */
    failForkCause: null as unknown | null,
  };
  const projects = [
    shellOf(company, "/company/app"),
    shellOf(other, "/company/other"),
    shellOf(personal, "/me/app"),
    shellOf(scratch, "/scratch"),
  ];
  const patch = (threadId: string, change: Partial<OrchestrationV2ThreadShell>) => {
    const thread = threads.get(threadId);
    if (thread) threads.set(threadId, { ...thread, ...change });
  };
  for (const name of options.running ?? [])
    patch(name, { activeRunId: RunId.make(`turn-${name}`) });
  const getThreadRecords = ((threadId: ThreadId) =>
    Effect.succeed({
      thread: threads.get(threadId),
      runs: options.running?.includes(threadId)
        ? [{ id: threads.get(threadId)?.activeRunId, status: "running" }]
        : control.endedTurn
          ? [{ id: control.endedTurn, status: "completed" }]
          : [],
      runtimeRequests: [],
    })) as OrchestratorV2["Service"]["getThreadRecords"];
  const infra = Layer.mergeAll(
    enrolledAs(ME),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
    }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: (root) => Effect.succeed(options.repositoryIdentity?.(root) ?? null),
    }),
    Layer.mock(ProjectService)({
      getById: (projectId) =>
        Effect.succeed(
          Option.fromNullishOr(projects.find((project) => project.id === projectId)) as never,
        ),
      getShell: (projectId) =>
        Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === projectId))),
      getByWorkspaceRoot: (folder) =>
        Effect.succeed(
          Option.fromNullishOr(
            projects.find((project) => project.workspaceRoot === folder),
          ) as never,
        ),
      create: (input) =>
        Effect.gen(function* () {
          const project = shellOf(input.projectId, input.workspaceRoot);
          projects.push(project);
          if (control.failReadback)
            return yield* Effect.fail({ message: "Failed after commit." } as never);
          return project as never;
        }),
      listShells: () => Effect.succeed(projects),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.sync(() => {
        // Like the real call: the one home is made on first use, then found again.
        if (!projects.some((project) => project.id === scratch)) {
          control.homes += 1;
          projects.push(shellOf(scratch, "/scratch"));
        }
        return { projectId: scratch };
      }),
      isScratchProject: (projectId) => Effect.succeed(projectId === scratch),
      scratchRoot: Effect.succeedSome("/scratch"),
      folderForThread: ({ threadId }) =>
        Effect.sync(() => {
          control.folders += 1;
          return Option.some(`/scratch/2026-01-01-${threadId.replace(/[^a-z0-9]/g, "")}`);
        }),
    }),
    Layer.mock(ThreadWorkspaceService)({
      moveWorkspace: () =>
        Effect.sync(() => {
          control.moved = true;
          return { projectId: other, cwd: "/company/other" };
        }),
      promote: () =>
        Effect.sync(() => {
          control.promoted = true;
          return { projectId: personal };
        }),
    }),
    Layer.mock(ProviderRegistry)({}),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        defaultThreadEnvMode: options.worktrees ? "worktree" : "local",
        newWorktreesStartFromOrigin: false,
      }),
    }),
    Layer.mock(TaskFolders)({ plan: () => Effect.succeed(null) }),
    WorktreeSetupTracker.layer,
    Layer.mock(ProjectSetupScriptRunner)({
      runForThread: ({ worktreePath }) =>
        Effect.sync(() => {
          setupRuns.push(worktreePath);
          return {
            status: "started",
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "pnpm install",
            terminalId: "setup-setup",
            cwd: worktreePath,
            async: true,
            completion: Effect.succeed({ exitCode: control.setupExit, durationMs: 1 }),
          } as const;
        }),
    }),
    Layer.mock(GitWorkflowService)({
      currentBranch: () => Effect.succeed("main"),
      hasCommit: () => Effect.succeed(true),
      createWorktree: (input) =>
        Effect.sync(() => {
          const path = `/wt/${worktrees.made.length + 1}`;
          worktrees.made.push(path);
          return { worktree: { path, refName: input.newRefName! } };
        }),
      removeWorktree: (input) => Effect.sync(() => void worktrees.removed.push(input.path)),
      deleteLocalBranch: () => Effect.void,
    }),
    Layer.mock(GitVcsDriver)({
      execute: ({ args }) =>
        Effect.sync(() => {
          const thread = [...threads.values()].find((candidate) =>
            candidate.branch?.startsWith("banneret/move-"),
          );
          const stdout =
            args[0] === "symbolic-ref"
              ? (thread?.branch ?? "")
              : args[0] === "status"
                ? control.worktreeStatus
                : "refs/heads/main";
          return { stdout } as never;
        }),
    }),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(ScheduledTaskService)({
      list: () => Effect.succeed({ tasks } as never),
      moveThreadTasks: (input) =>
        control.failTasks
          ? Effect.fail({ message: "The task store is busy." } as never)
          : Effect.sync(() => {
              tasksMoved.push({ ...input, threadIds: [...input.threadIds] });
              for (const task of tasks)
                if (input.threadIds.includes(task.threadId as ThreadId))
                  task.projectId = input.projectId;
            }),
    }),
    Layer.mock(OrchestratorV2)({
      getThreadRecords,
      listActiveThreads: (projectId) =>
        Effect.succeed(
          [...threads.values()].filter(
            (thread) => thread.projectId === projectId && !thread.archivedAt,
          ) as never,
        ),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(threads.get(threadId) ?? null),
      getShellSnapshot: (options?: { readonly projectId?: ProjectId }) =>
        Effect.succeed({
          threads: [...threads.values()].filter(
            (thread) => options?.projectId === undefined || thread.projectId === options.projectId,
          ),
          archivedThreads: [],
        } as never),
      readShellSnapshot: () =>
        Effect.succeed(
          Effect.succeed({
            threads: [],
            archivedThreads: [],
          } as never),
        ),
      getThreadRecords,
      getWorkspaceMoveBlocker: () =>
        Effect.sync(() => (control.savingCheckpoint ? ("checkpoint-capture" as const) : null)),
      hasUnsettledCheckpointCapture: () =>
        Deferred.succeed(control.askedForCheckpoint, undefined).pipe(
          Effect.andThen(Effect.sync(() => control.savingCheckpoint)),
        ),
      streamDomainEvents: Stream.never,
      dispatch: ((command: { type: string; threadId: string; [key: string]: unknown }) =>
        Effect.gen(function* () {
          commands.push(command);
          if (command.type === "thread.metadata.update")
            patch(command.threadId, {
              worktreePath: command["worktreePath"] as string | null,
              branch: command["branch"] as string | null,
            });
          else if (command.type === "thread.workspace.move") {
            if (control.refuseMove) return yield* Effect.fail({ cause: control.refuseMove });
            patch(command.threadId, {
              projectId: command["projectId"] as ProjectId,
              worktreePath: command["worktreePath"] as string | null,
              branch: null,
            });
          } else if (command.type === "thread.project.adopt-folder") {
            if (options.failAdopt) return yield* Effect.fail({ cause: "The project is busy." });
            patch(command.threadId, {
              projectId: command["projectId"] as ProjectId,
              worktreePath: (command["folder"] as string | undefined) ?? null,
            });
            yield* control.afterAdopt;
          } else if (command.type === "thread.fork") {
            if (control.failForkCause !== null)
              return yield* new OrchestratorDispatchError({
                commandId: command.commandId as never,
                commandType: command.type,
                cause: control.failForkCause,
              });
            const source = threads.get(command["sourceThreadId"] as string);
            const target = {
              ...source!,
              id: command["targetThreadId"] as ThreadId,
              lineage: {
                rootThreadId: source!.id,
                parentThreadId: source!.id,
                relationshipToParent: "fork" as const,
              },
            };
            const beforeCreation = yield* makeScratchCreation;
            yield* beforeCreation([
              {
                id: EventId.make(`event:${target.id}`),
                type: "thread.created",
                threadId: target.id,
                providerInstanceId: target.providerInstanceId,
                occurredAt: target.createdAt,
                payload: { ...target, snoozedUntil: null, snoozedAt: null, lastVisitedAt: null },
              } satisfies OrchestrationV2DomainEvent,
            ]);
            threads.set(target.id, target);
          } else if (command.type === "thread.settle")
            patch(command.threadId, { settledAt: SETTLED_AT });
          else if (command.type === "thread.delete")
            patch(command.threadId, { deletedAt: SETTLED_AT });
          return { sequence: 1 } as never;
        })) as never,
    }),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services>>) =>
    Workspaces.put({
      workspaces: [
        {
          id: companyWorkspaceId,
          name: "Company",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: ["path:local:/company/app", "path:local:/company/other"],
          relay: { origin: relayOrigin, displayName: "Company" },
        },
      ],
    }).pipe(Effect.andThen(effect), Effect.provide(services), withCompanyPolicy);
  const services = infra.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "thread-move-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return {
    run,
    threads,
    commands,
    tasksMoved,
    tasks,
    control,
    patch,
    projects,
    worktrees,
    setupRuns,
  };
}

const moveInApp = (session: typeof moveSession) =>
  rpcHandlers(session)[BANNERET_THREAD_MOVE_WS_METHODS.move]({
    threadId: id("in-company"),
    projectId: other,
  });

/** The setup card once the script has ended. */
const setupEnded = Effect.flatMap(WorktreeSetupTracker.WorktreeSetupTracker, (tracker) =>
  tracker.stream(id("in-company")).pipe(
    Stream.filter((snapshot) => snapshot !== null && snapshot.phase !== "running"),
    Stream.runHead,
  ),
);

it.effect.each([
  { exitCode: 0, status: "done" },
  { exitCode: 1, status: "failed" },
])(
  "a person's move into a new worktree runs its setup script (exit $exitCode)",
  ({ exitCode, status }) => {
    const w = world({ worktrees: true });
    w.control.setupExit = exitCode;
    return w.run(
      Effect.gen(function* () {
        yield* moveInApp(personMoveSession);
        const snapshot = Option.getOrThrow(yield* setupEnded);
        expect(w.setupRuns).toEqual(["/wt/1"]);
        expect(snapshot).toMatchObject({ phase: "done", setupScript: { name: "Setup" } });
        expect(snapshot?.stages).toMatchObject([
          { id: "setup-script", status, detail: `exited with ${exitCode}` },
          { id: "agent", status: "done" },
        ]);
        // The move stays, whatever the script did.
        expect(w.threads.get("in-company")).toMatchObject({
          projectId: other,
          worktreePath: "/wt/1",
        });
        expect(w.worktrees.removed).toEqual([]);
      }),
    );
  },
);

it.effect.each([
  { name: "a session that is not a person's", run: moveInApp(moveSession) },
  {
    name: "an agent's move",
    run: moveHandler(id("in-company"), {
      action: "move",
      projectId: other,
      threadId: id("in-company"),
    }),
  },
  {
    name: "a move the app did not ask for, such as a linked machine's",
    run: move({ threadId: id("in-company"), projectId: other }, personMoveSession),
  },
  {
    name: "a person's copy",
    run: rpcHandlers(personMoveSession)[BANNERET_THREAD_MOVE_WS_METHODS.copy]({
      threadId: id("in-company"),
      projectId: other,
    }),
  },
])("no setup script runs for $name", ({ run }) => {
  const w = world({ worktrees: true });
  return w.run(
    Effect.gen(function* () {
      yield* run;
      for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
      expect(w.worktrees.made).toEqual(["/wt/1"]);
      expect(w.setupRuns).toEqual([]);
    }),
  );
});

it.effect("a move to the project's own checkout runs no setup script", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* moveInApp(personMoveSession);
      for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
      expect(w.setupRuns).toEqual([]);
    }),
  );
});

it.effect("a thread in a project moves to another project and keeps its id", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      expect((yield* plan({ threadId: id("in-company"), projectId: personal })).mode).toBe("move");
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: personal,
        worktreePath: null,
      });
      expect(w.tasksMoved).toEqual([{ threadIds: ["in-company"], projectId: personal }]);
      // Folder first, then the project: a failure between the two has a way back.
      expect(w.commands.map((command) => command.type)).toEqual([
        "thread.metadata.update",
        "thread.project.adopt-folder",
      ]);
      expect(w.commands[0]).toMatchObject({ worktreePath: "/me/app", branch: null });
    }),
  );
});

it.effect("a move into a project that asks for worktrees puts the thread in a new one", () => {
  const w = world({ worktrees: true });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: personal });
      const moved = w.threads.get("in-company")!;
      expect(moved).toMatchObject({ projectId: personal, worktreePath: "/wt/1" });
      expect(moved.branch).toMatch(/^banneret\/move-/);
      expect(w.commands.at(-1)).toMatchObject({
        type: "thread.project.adopt-folder",
        folder: "/wt/1",
      });

      // Nothing was changed in it, so the thread can go back: the Undo of the move.
      const back = { threadId: id("in-company"), projectId: company };
      expect((yield* plan(back)).mode).toBe("move");
      // Once it holds work, the thread is copied instead.
      w.control.worktreeStatus = "?? notes.txt";
      expect((yield* plan(back)).mode).toBe("copy");
      w.control.worktreeStatus = "";
      yield* move(back);
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: company,
        worktreePath: "/wt/2",
      });
      expect(w.worktrees.removed).toEqual([]);
    }),
  );
});

it.effect("a move that fails removes the worktree it made and leaves the thread", () => {
  const w = world({ worktrees: true, failAdopt: true });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: personal }).pipe(Effect.flip);
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: company,
        worktreePath: null,
        branch: liveThreadShell(id("in-company")).branch,
      });
      expect(w.worktrees.removed).toEqual(["/wt/1"]);
    }),
  );
});

it.effect("a move that stopped after making its worktree finishes in that worktree", () => {
  const w = world({ worktrees: true });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: personal });
      // The folder step landed, the project step did not.
      w.patch("in-company", { projectId: company });
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: personal,
        worktreePath: "/wt/1",
      });
      expect(w.worktrees.made).toEqual(["/wt/1"]);
    }),
  );
});

it.effect("a move into No project makes no worktree", () => {
  const w = world({ worktrees: true });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: null });
      expect(w.worktrees.made).toEqual([]);
    }),
  );
});

it.effect("a thread moves into No project and keeps working where it did", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: null });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: scratch,
        worktreePath: "/company/app",
      });
      expect(w.control.folders).toBe(0);
    }),
  );
});

it.effect("a thread that kept its project's root in No project moves on to another project", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: null });
      expect((yield* plan({ threadId: id("in-company"), projectId: personal })).mode).toBe("move");
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.threads.get("in-company")).toMatchObject({ projectId: personal });
    }),
  );
});

it.effect("a thread with a worktree moves into No project and keeps its worktree", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const input = { threadId: id("in-worktree"), projectId: null };
      expect((yield* plan(input)).mode).toBe("move");
      yield* move(input);
      expect(w.threads.get("in-worktree")).toMatchObject({
        projectId: scratch,
        worktreePath: "/wt/feature",
      });
      expect(w.control.folders).toBe(0);
    }),
  );
});

it.effect("moving one No project thread leaves the others where they are", () => {
  const w = world();
  w.threads.set("also-scratch", {
    ...liveThreadShell(id("also-scratch")),
    projectId: scratch,
    worktreePath: "/scratch/f2",
  });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-scratch"), projectId: personal });
      expect(w.threads.get("in-scratch")?.projectId).toBe(personal);
      expect(w.threads.get("also-scratch")).toMatchObject({
        projectId: scratch,
        worktreePath: "/scratch/f2",
      });
    }),
  );
});

it.effect("a thread with a worktree is offered a copy, and a move is refused", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      expect((yield* plan({ threadId: id("in-worktree"), projectId: personal })).mode).toBe("copy");
      const error = yield* Effect.flip(move({ threadId: id("in-worktree"), projectId: personal }));
      expect(error.message).toContain("Copy it into the project");
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a No project thread is copied only when its folder holds files", () => {
  const w = world();
  return w.run(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "thread-move-" });
        w.threads.set("in-scratch", {
          ...(w.threads.get("in-scratch") as OrchestrationV2ThreadShell),
          worktreePath: folder,
        });
        const modeOf = Effect.map(
          plan({ threadId: id("in-scratch"), projectId: personal }),
          (result) => result.mode,
        );
        expect(yield* modeOf).toBe("move");
        yield* fs.makeDirectory(`${folder}/node_modules`);
        expect(yield* modeOf).toBe("move");
        yield* fs.writeFileString(`${folder}/notes.md`, "work in progress");
        expect(yield* modeOf).toBe("copy");
        yield* fs.remove(folder, { recursive: true });
        expect(yield* modeOf).toBe("move");
      }),
    ),
  );
});

it.effect("a move is refused while the thread has unfinished work", () => {
  const w = world({ running: ["busy"] });
  return w.run(
    Effect.gen(function* () {
      expect(yield* plan({ threadId: id("busy"), projectId: personal })).toMatchObject({
        mode: "refused",
        reason: "Finish or stop the current turn first.",
      });
      yield* Effect.flip(move({ threadId: id("busy"), projectId: personal }));
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a move of the caller's own thread waits for its turn to end", () => {
  const running = ["in-company", "busy"];
  const w = world({ running });
  const kept: string[] = [];
  const approved = TurnEndMoves.of({
    keep: (thread) => Effect.sync(() => void kept.push(thread)),
    register: () => Effect.void,
  });
  return w.run(
    Effect.gen(function* () {
      const ask = (caller: string, threadId = caller) =>
        moveHandler(id(caller), { action: "move", projectId: other, threadId: id(threadId) });
      expect(yield* ask("in-company").pipe(Effect.provideService(TurnEndMoves, approved))).toEqual({
        threadId: "in-company",
        status: movesAtTurnEnd,
      });
      expect(kept).toEqual(["in-company"]);
      expect(w.threads.get("in-company")?.projectId).toBe(company);
      expect(w.commands).toEqual([]);

      // Another thread's unfinished work still refuses the move, approved or not.
      const other_ = yield* Effect.flip(
        ask("in-company", "busy").pipe(Effect.provideService(TurnEndMoves, approved)),
      );
      expect(other_.message).toBe("Finish or stop the current turn first.");
      // Without a keeper, a busy thread's own move is refused as before.
      expect((yield* Effect.flip(ask("in-company"))).message).toBe(
        "Finish or stop the current turn first.",
      );
      expect(kept).toHaveLength(1);

      // The turn ends: the keeper runs the same call again, and it moves.
      running.splice(running.indexOf("in-company"), 1);
      w.patch("in-company", { activeRunId: null });
      expect(yield* ask("in-company").pipe(Effect.provideService(TurnEndMoves, approved))).toEqual({
        threadId: "in-company",
      });
      expect(w.threads.get("in-company")?.projectId).toBe(other);
      expect(kept).toHaveLength(1);
    }),
  );
});

it.effect("an agent's plan answers while a turn runs; its move still waits", () => {
  const w = world({ running: ["in-company"] });
  return w.run(
    Effect.gen(function* () {
      const ask = (action: "plan" | "move") =>
        moveHandler(id("in-company"), { action, projectId: other });
      expect(yield* ask("plan")).toMatchObject({ mode: "move" });
      expect((yield* Effect.flip(ask("move"))).message).toBe(
        "Finish or stop the current turn first.",
      );
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a failed project change puts the folder back", () => {
  const w = world({ failAdopt: true });
  return w.run(
    Effect.gen(function* () {
      const before = w.threads.get("in-company");
      const error = yield* Effect.flip(move({ threadId: id("in-company"), projectId: personal }));
      expect(error.message).toContain("The project is busy.");
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: company,
        worktreePath: before?.worktreePath,
        branch: before?.branch,
      });
      expect(w.tasksMoved).toEqual([]);
    }),
  );
});

describe("a move to a project's root, inside the thread's workspace, is upstream's move", () => {
  const input = { threadId: id("in-company"), projectId: other };

  it.effect("moves the thread in one command, with its scheduled tasks", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* move(input);
        expect(w.commands).toMatchObject([
          { type: "thread.workspace.move", projectId: other, worktreePath: null },
        ]);
        expect(w.threads.get("in-company")).toMatchObject({
          projectId: other,
          worktreePath: null,
          branch: null,
        });
        expect(w.tasksMoved.at(-1)).toEqual({ threadIds: ["in-company"], projectId: other });
      }),
    );
  });

  it.effect("into a project that asks for worktrees takes the Hub's own steps", () => {
    const w = world({ worktrees: true });
    return w.run(
      Effect.gen(function* () {
        yield* move(input);
        expect(w.commands.map((command) => command.type)).toEqual([
          "thread.metadata.update",
          "thread.project.adopt-folder",
        ]);
        expect(w.threads.get("in-company")).toMatchObject({
          projectId: other,
          worktreePath: "/wt/1",
        });
      }),
    );
  });

  it.effect("says why the orchestrator refused, after the Hub's own words", () => {
    const w = world();
    w.control.refuseMove = "The current session is still running background agents.";
    return w.run(
      Effect.gen(function* () {
        expect((yield* Effect.flip(move(input))).message).toBe(
          "Could not move the thread. The current session is still running background agents.",
        );
        expect(w.threads.get("in-company")?.projectId).toBe(company);
        expect(w.tasksMoved).toEqual([]);
      }),
    );
  });

  it.effect("is refused while the thread's checkpoint is being saved, and plan says so", () => {
    const w = world();
    w.control.savingCheckpoint = true;
    const reason = "This thread is still saving a checkpoint. Try again after it finishes.";
    return w.run(
      Effect.gen(function* () {
        expect(yield* plan(input)).toMatchObject({ mode: "refused", reason });
        expect((yield* Effect.flip(move(input))).message).toBe(reason);
        expect(w.commands).toEqual([]);
        // The Hub's own steps never waited for a checkpoint, so No project still takes the thread.
        expect((yield* plan({ ...input, projectId: null })).mode).toBe("move");
      }),
    );
  });

  it.effect("says the thread moved when only its scheduled tasks did not", () => {
    const w = world();
    w.tasks.push({ threadId: "in-company", projectId: company });
    w.control.failTasks = true;
    return w.run(
      Effect.gen(function* () {
        expect((yield* Effect.flip(move(input))).message).toBe(
          "The thread moved, but its scheduled tasks did not. The task store is busy.",
        );
        expect(w.threads.get("in-company")?.projectId).toBe(other);
        w.control.failTasks = false;
        yield* move(input);
        expect(w.tasks).toEqual([{ threadId: "in-company", projectId: other }]);
      }),
    );
  });

  it.effect("refuses an overlapping move of the same thread but allows a later retry", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const first = yield* Effect.forkChild(
          moveThread(input, {
            ...personMoveSession,
            verifiedPerson: Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as(true),
            ),
          }),
        );
        yield* Deferred.await(entered);
        const back = { threadId: input.threadId, projectId: company };
        const second = yield* Effect.forkChild(Effect.result(move(back)));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        expect(yield* Fiber.join(second)).toMatchObject({
          _tag: "Failure",
          failure: {
            message: "This thread is already moving. Wait for it to finish, then try again.",
          },
        });
        expect(w.threads.get("in-company")?.projectId).toBe(other);
        yield* move(back);
        expect(w.threads.get("in-company")?.projectId).toBe(company);
      }),
    );
  });

  it.effect("releases a thread for another move when the first is interrupted", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const first = yield* Effect.forkChild(
          moveThread(input, {
            ...personMoveSession,
            verifiedPerson: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
          }),
        );
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(first);
        yield* move(input);
        expect(w.threads.get("in-company")?.projectId).toBe(other);
      }),
    );
  });

  // The Hub's guard takes the thread lease lock, which this move already holds.
  it.effect("does not wait on itself when the app's move service is the guarded one", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* move(input).pipe(
          Effect.provide(promotionGuard.pipe(Layer.provide(threadWorkspaceLayer))),
        );
        expect(w.threads.get("in-company")?.projectId).toBe(other);
      }),
    );
  });
});

it.effect("a move kept for a turn's end waits until the turn's checkpoint is saved", () => {
  const w = world();
  w.control.savingCheckpoint = true;
  w.control.endedTurn = RunId.make("turn-ended");
  return w.run(
    Effect.gen(function* () {
      const ran = yield* Deferred.make<string>();
      const moves = yield* TurnEndMoves;
      yield* moves.register((caller) => Deferred.succeed(ran, caller));
      yield* moves.keep(id("in-company"), RunId.make("turn-ended"), { action: "move" });
      yield* Deferred.await(w.control.askedForCheckpoint);
      expect(yield* Deferred.isDone(ran)).toBe(false);
      w.control.savingCheckpoint = false;
      yield* TestClock.adjust("1 second");
      expect(yield* Deferred.await(ran)).toBe("in-company");
    }).pipe(Effect.provide(turnEndMovesLayer)),
  );
});

it.effect(
  "a move ends the roles the thread held in the workspace it leaves, and says so first",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
        yield* selection({
          action: "set",
          relayOrigin,
          projectId: company,
          threadId: id("in-company"),
        });
        expect(
          (yield* plan({ threadId: id("in-company"), projectId: personal }, personMoveSession))
            .endedRoles,
        ).toEqual([
          { role: "main", workspace: "Company" },
          { role: "project", project: company },
        ]);
        const input = { threadId: id("in-company"), projectId: personal };
        expect(yield* Effect.flip(move(input, moveSession))).toMatchObject({
          message:
            "Only a confirmed device of the person can move a main orchestrator to another workspace.",
        });
        expect(w.commands).toEqual([]);
        expect((yield* selection({ action: "get", relayOrigin })).main).toBe(input.threadId);
        yield* move(input, personMoveSession);
        // The main role ended, so the person is to be asked again.
        expect(yield* selection({ action: "get", relayOrigin })).toEqual({
          main: null,
          projects: {},
          choice: "deferred",
        });
      }),
    );
  },
);

it.effect("a move inside the workspace keeps the main role and ends the project role", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
      yield* selection({
        action: "set",
        relayOrigin,
        projectId: company,
        threadId: id("in-company"),
      });
      const input = { threadId: id("in-company"), projectId: other };
      expect((yield* Effect.flip(move(input))).message).toContain("approve");
      yield* move(input).pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect(yield* selection({ action: "get", relayOrigin })).toEqual({
        main: id("in-company"),
        projects: {},
      });
    }),
  );
});

it.effect("a copy is a new thread in the project and leaves the original in place", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const result = yield* copy({ threadId: id("in-worktree"), projectId: personal });
      expect(result.threadId).not.toBe(id("in-worktree"));
      expect(w.threads.get("in-worktree")).toMatchObject({
        projectId: company,
        worktreePath: "/wt/feature",
      });
      expect(w.threads.get(result.threadId)).toMatchObject({
        projectId: personal,
        worktreePath: null,
        branch: null,
      });
    }),
  );
});

it.effect("a transfer copy to Default No project ignores the source's stale company owner", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const source = id("in-personal");
      yield* recordScratchOwner(source, companyWorkspaceId);
      const result = yield* copy({ threadId: source, projectId: null });
      expect(w.threads.get(result.threadId)?.projectId).toBe(scratch);
      expect(yield* readScratchOwners).toEqual({ [source]: companyWorkspaceId });
    }),
  );
});

it.effect("a copy that cannot be placed is removed, not left as a stray", () => {
  const w = world({ failAdopt: true });
  return w.run(
    Effect.gen(function* () {
      yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      const removed = w.commands.find((command) => command.type === "thread.delete");
      expect(removed).toBeDefined();
    }),
  );
});

it.effect("copy gives a readable message when there is no stable source run", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      w.control.failForkCause = "No stable source run was found for fork source latest_stable.";
      const error = yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      expect(error.message).toContain("no completed turn");
    }),
  );
});

it.effect("copy that finds no stable source run leaves the original unchanged", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      w.control.failForkCause = "No stable source run was found for fork source latest_stable.";
      const threadCount = w.threads.size;
      yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      expect(w.threads.size).toBe(threadCount);
      expect(w.commands.find((c) => c.type === "thread.delete")).toBeUndefined();
      expect(w.threads.get("in-worktree")).toMatchObject({
        projectId: company,
        worktreePath: "/wt/feature",
      });
    }),
  );
});

it.effect("copy succeeds after clearing the no-stable-run failure", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      w.control.failForkCause = "No stable source run was found for fork source latest_stable.";
      yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      w.control.failForkCause = null;
      const result = yield* copy({ threadId: id("in-worktree"), projectId: personal });
      expect(result.threadId).not.toBe(id("in-worktree"));
    }),
  );
});

it.effect("a fork failure with an object cause keeps the Could not copy prefix", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      w.control.failForkCause = { message: "Database unavailable.", code: 503 };
      const error = yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      expect(error.message).toContain("Could not copy the thread.");
      expect(error.message).not.toContain("no completed turn");
    }),
  );
});

it.effect(
  "Default designates a main orchestrator, and a designated thread is never auto-settled",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const result = yield* selection({ action: "set", threadId: id("in-personal") });
        expect(result.main).toBe(id("in-personal"));
        expect((yield* yield* designatedThreads).has(id("in-personal"))).toBe(true);
        yield* selection({ action: "set", threadId: null });
        expect((yield* yield* designatedThreads).has(id("in-personal"))).toBe(false);
      }),
    );
  },
);

it.effect("designating a thread outside the workspace needs the person to say it may move", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        selection({ action: "set", relayOrigin, threadId: id("in-personal") }),
      );
      expect(refused.message).toBe("Move this thread into Company first.");
      const moved = yield* selection(
        {
          action: "set",
          relayOrigin,
          threadId: id("in-personal"),
          moveIn: true,
        },
        "person",
        moveSession,
      );
      expect(moved.main).toBe(id("in-personal"));
      expect(w.threads.get("in-personal")?.projectId).toBe(scratch);
    }),
  );
});

it.effect("replacing a main orchestrator asks, and each answer gives its result", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", threadId: id("in-personal") });
      w.threads.set("second", { ...liveThreadShell(id("second")), projectId: scratch });
      const asked = yield* Effect.flip(selection({ action: "set", threadId: id("second") }));
      expect(asked.message).toContain("Choose whether to settle");
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));

      yield* selection({ action: "set", threadId: id("second"), replace: "keep" });
      expect((yield* selection({ action: "get" })).main).toBe(id("second"));
      expect(w.threads.get("in-personal")?.settledAt ?? null).toBeNull();

      yield* selection({ action: "set", threadId: id("in-personal"), replace: "settle" });
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));
      expect(w.threads.get("second")?.settledAt).toBeTruthy();
    }),
  );
});

it.effect("a replace that would settle a working thread changes nothing", () => {
  const w = world({ running: ["in-personal"] });
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", threadId: id("in-personal") });
      w.threads.set("second", { ...liveThreadShell(id("second")), projectId: scratch });
      const error = yield* Effect.flip(
        selection({ action: "set", threadId: id("second"), replace: "settle" }),
      );
      expect(error.message).toContain("still working");
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));
    }),
  );
});

it.effect("replacing or clearing a project slot preserves the same holder's main role", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const holder = id("in-company");
      const replacement = id("in-other");
      w.patch("in-other", { projectId: company });
      yield* selection({ action: "set", relayOrigin, threadId: holder });
      yield* selection({ action: "set", relayOrigin, projectId: company, threadId: holder });
      expect(
        yield* selection({
          action: "set",
          relayOrigin,
          projectId: company,
          threadId: replacement,
          replace: "settle",
        }),
      ).toMatchObject({ main: holder, projects: { [company]: replacement } });
      expect(w.commands.some((command) => command.type === "thread.settle")).toBe(false);
      expect(
        yield* selection({
          action: "set",
          relayOrigin,
          projectId: company,
          threadId: null,
        }),
      ).toMatchObject({ main: holder, projects: {} });
    }),
  );
});

it.effect("a thread is the main orchestrator of one workspace only", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
      const error = yield* Effect.flip(
        selection({ action: "set", threadId: id("in-company"), moveIn: true }),
      );
      expect(error.message).toContain("Retire this thread as main orchestrator for Company first.");
      yield* saveDesignations("personal", { main: null, projects: {} });
    }),
  );
});

// A move is stopped between its folder step and its project step: the thread holds the new folder
// and still the old project. Asking for the same move again finishes it, wherever it was going.
const folderStep = (w: ReturnType<typeof world>, thread: string, folder: string) =>
  w.patch(thread, { worktreePath: folder, branch: null });
const finishedBy = (w: ReturnType<typeof world>) => w.commands.map((command) => command.type);

it.effect("a project move stopped after its folder step is finished by asking again", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      folderStep(w, "in-company", "/me/app");
      expect(yield* plan({ threadId: id("in-company"), projectId: personal })).toMatchObject({
        mode: "move",
      });
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: personal,
        worktreePath: null,
      });
      // Only the project step runs: the folder is already the target's.
      expect(finishedBy(w)).toEqual(["thread.project.adopt-folder"]);
      expect(w.tasksMoved).toEqual([{ threadIds: ["in-company"], projectId: personal }]);
    }),
  );
});

it.effect("a No project thread stopped after its folder step finishes into the project", () => {
  const w = world();
  return w.run(
    Effect.scoped(
      Effect.gen(function* () {
        // The target root holds files, which a thread's own folder would make a copy of.
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "thread-move-root-" });
        yield* fs.writeFileString(`${root}/README.md`, "a project");
        (
          w.projects.find((project) => project.id === personal) as { workspaceRoot: string }
        ).workspaceRoot = root;
        folderStep(w, "in-scratch", root);
        expect((yield* plan({ threadId: id("in-scratch"), projectId: personal })).mode).toBe(
          "move",
        );
        yield* move({ threadId: id("in-scratch"), projectId: personal });
        expect(w.threads.get("in-scratch")).toMatchObject({
          projectId: personal,
          worktreePath: null,
        });
        expect(finishedBy(w)).toEqual(["thread.project.adopt-folder"]);
      }),
    ),
  );
});

it.effect("a move into No project stopped after its folder step keeps the folder it made", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      folderStep(w, "in-company", "/scratch/2026-01-01-incompany");
      expect((yield* plan({ threadId: id("in-company"), projectId: null })).mode).toBe("move");
      yield* move({ threadId: id("in-company"), projectId: null });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: scratch,
        worktreePath: "/scratch/2026-01-01-incompany",
      });
      // No second folder is made, and the folder step is not run again.
      expect(w.control.folders).toBe(0);
      expect(finishedBy(w)).toEqual(["thread.project.adopt-folder"]);
    }),
  );
});

it.effect(
  "a project step that fails after a stopped move leaves the thread to finish later",
  () => {
    const w = world({ failAdopt: true });
    return w.run(
      Effect.gen(function* () {
        folderStep(w, "in-company", "/me/app");
        yield* Effect.flip(move({ threadId: id("in-company"), projectId: personal }));
        // The old folder is no longer known, so it is not written back over the new one.
        expect(w.threads.get("in-company")).toMatchObject({
          projectId: company,
          worktreePath: "/me/app",
        });
        expect(finishedBy(w)).toEqual(["thread.project.adopt-folder"]);
      }),
    );
  },
);

it.effect("a folder that is only like a thread's own No project folder is kept as it is", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      // Another thread's folder under the No project root is not this thread's halfway state.
      folderStep(w, "in-company", "/scratch/2026-01-01-someoneelse");
      yield* move({ threadId: id("in-company"), projectId: null });
      expect(w.threads.get("in-company")?.worktreePath).toBe("/scratch/2026-01-01-someoneelse");
      expect(w.control.folders).toBe(0);
    }),
  );
});

it.effect(
  "designating a thread whose move into No project stopped halfway finishes the move",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        folderStep(w, "in-personal", "/scratch/2026-01-01-inpersonal");
        const result = yield* selection(
          {
            action: "set",
            relayOrigin,
            threadId: id("in-personal"),
            moveIn: true,
          },
          "person",
          moveSession,
        );
        expect(result.main).toBe(id("in-personal"));
        expect(w.threads.get("in-personal")).toMatchObject({
          projectId: scratch,
          worktreePath: "/scratch/2026-01-01-inpersonal",
        });
        expect(w.control.folders).toBe(0);
      }),
    );
  },
);

it.effect("a move stopped before its tasks moved finishes them when asked again", () => {
  const w = world();
  w.tasks.push({ threadId: "in-company", projectId: company });
  w.control.failTasks = true;
  return w.run(
    Effect.gen(function* () {
      const error = yield* Effect.flip(move({ threadId: id("in-company"), projectId: personal }));
      expect(error.message).toContain("The thread moved, but its scheduled tasks did not.");
      expect(w.threads.get("in-company")?.projectId).toBe(personal);
      expect(w.tasks[0]?.projectId).toBe(company);
      // The thread is in the project already, yet the move is not over.
      expect(yield* plan({ threadId: id("in-company"), projectId: personal })).toMatchObject({
        mode: "move",
      });
      w.control.failTasks = false;
      const commandsBefore = w.commands.length;
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.tasks[0]?.projectId).toBe(personal);
      expect(w.commands.length).toBe(commandsBefore);
      // With nothing left to finish, it is there.
      expect(yield* plan({ threadId: id("in-company"), projectId: personal })).toMatchObject({
        mode: "refused",
        reason: "This thread is already there.",
      });
    }),
  );
});

it.effect("an agent works in its own workspace and No project only", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const into = (caller: string, projectId: ProjectId | null, threadId = caller) =>
        moveHandler(id(caller), { action: "move", projectId, threadId: id(threadId) });
      // A company thread: another project of the company, and No project, but not Default.
      yield* into("in-company", other);
      expect(w.threads.get("in-company")?.projectId).toBe(other);
      const refused = yield* Effect.flip(into("in-other", personal));
      expect(refused.message).toBe(
        "Agents work in their own workspace (Company) and No project only.",
      );
      yield* into("in-other", null);
      expect(w.threads.get("in-other")?.projectId).toBe(scratch);
      // Plan and copy are held to the same rule.
      const planned = yield* Effect.flip(
        moveHandler(id("in-company"), { action: "plan", projectId: personal }),
      );
      expect(planned.message).toContain("own workspace (Company)");
      const copied = yield* Effect.flip(
        moveHandler(id("in-company"), { action: "copy", projectId: personal }),
      );
      expect(copied.message).toContain("own workspace (Company)");
      // A No project thread that is nobody's main orchestrator works in Default.
      yield* into("in-scratch", personal);
      expect(w.threads.get("in-scratch")?.projectId).toBe(personal);
      const outside = yield* Effect.flip(into("in-personal", company));
      expect(outside.message).toContain("own workspace (Default)");
      const crossWorkspace = yield* Effect.flip(into("in-personal", null, "in-company"));
      const missing = yield* Effect.flip(into("in-personal", null, "unknown"));
      expect(crossWorkspace).toEqual(missing);
      expect(crossWorkspace._tag).toBe("OrchestratorMcpFailure");
      expect(crossWorkspace).toMatchObject({ code: "thread_not_found" });
    }),
  );
});

it.effect("an agent's orchestrator tool acts in its own workspace, named by its id", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const asCompany = (input: Partial<Parameters<typeof orchestratorHandler>[1]> = {}) =>
        orchestratorHandler(id("in-company"), { action: "get", ...input });
      expect(yield* asCompany()).toEqual({ main: null, projects: {} });
      // The workspace's name is not its id, and another workspace is not the agent's own.
      expect((yield* Effect.flip(asCompany({ workspace: "Company" }))).message).toContain(
        "own workspace (Company)",
      );
      expect((yield* Effect.flip(asCompany({ workspace: "personal" }))).message).toContain(
        "own workspace (Company)",
      );
      expect(
        yield* Effect.flip(asCompany({ action: "set", workspace: companyWorkspaceId })),
      ).toMatchObject({
        message: "Only a confirmed device of the person can change the main orchestrator.",
      });
      expect(
        yield* orchestratorHandler(id("in-personal"), { action: "get", workspace: "personal" }),
      ).toMatchObject({ main: null });
    }),
  );
});

it.effect("a copy an agent asks for is recorded as made by an agent through MCP", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* moveHandler(id("in-company"), {
        action: "copy",
        projectId: other,
        threadId: id("in-worktree"),
      });
      expect(w.commands.find((command) => command.type === "thread.fork")).toMatchObject({
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* copy({ threadId: id("in-worktree"), projectId: personal });
      expect(w.commands.filter((command) => command.type === "thread.fork").at(-1)).toMatchObject({
        createdBy: "user",
        creationSource: "web",
      });
    }),
  );
});

it.effect("WebSocket copies carry the session's verified author", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      for (const session of [moveSession, personMoveSession]) {
        yield* rpcHandlers(session)[BANNERET_THREAD_MOVE_WS_METHODS.copy]({
          threadId: id("in-worktree"),
          projectId: personal,
        });
      }
      expect(
        w.commands
          .filter((command) => command.type === "thread.fork")
          .map((command) => command.createdBy),
      ).toEqual(["agent", "user"]);
    }),
  );
});

const LOCAL = EnvironmentId.make("local");
const studio = {
  id: "studio",
  name: "Studio",
  kind: "solo",
  projectKeys: ["path:local:/studio/app"],
  updatedAt: "2026-11-20T00:00:00Z",
} as const;
const destination = (name: string, workspaceId = studio.id as string, environmentId = LOCAL) => ({
  threadId: id(name),
  projectId: null,
  destinationWorkspace: { environmentId, workspaceId },
});

it.effect(
  "another workspace's No project never makes a project for a project thread's folder",
  () => {
    const w = world();
    w.patch("in-personal", { worktreePath: "/studio/unregistered", branch: "feature" });
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        const input = destination("in-personal");
        expect(yield* plan(input, moveSession)).toMatchObject({ mode: "move" });
        yield* move(input, moveSession);
        expect(w.projects).toHaveLength(4);
        expect(w.threads.get("in-personal")).toMatchObject({
          projectId: scratch,
          worktreePath: "/studio/unregistered",
        });
        expect(yield* readScratchOwners).toMatchObject({ "in-personal": "studio" });
        expect(w.tasksMoved).toEqual([{ threadIds: ["in-personal"], projectId: scratch }]);
        expect(w.control.folders).toBe(0);
      }),
    );
  },
);

it.effect(
  "a project thread with no folder of its own keeps its project's root in No project",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        yield* move(destination("in-personal"), moveSession);
        expect(w.threads.get("in-personal")).toMatchObject({
          projectId: scratch,
          worktreePath: "/me/app",
        });
      }),
    );
  },
);

it.effect(
  "the first move into No project on a fresh machine makes the home once and keeps the folder",
  () => {
    const w = world();
    w.projects.splice(
      w.projects.findIndex((project) => project.id === scratch),
      1,
    );
    const homes = () => w.projects.filter((project) => project.id === scratch).length;
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        expect(homes()).toBe(0);
        yield* move({ threadId: id("in-company"), projectId: null });
        expect(w.control.homes).toBe(1);
        expect(homes()).toBe(1);
        expect(w.threads.get("in-company")).toMatchObject({
          projectId: scratch,
          worktreePath: "/company/app",
        });
        // The next move, here or into another workspace, finds the home and makes no project.
        yield* move(destination("in-personal"), moveSession);
        expect(w.control.homes).toBe(1);
        expect(homes()).toBe(1);
        expect(w.projects).toHaveLength(4);
        expect(w.threads.get("in-personal")).toMatchObject({
          projectId: scratch,
          worktreePath: "/me/app",
        });
        expect(w.control.folders).toBe(0);
      }),
    );
  },
);

it.effect(
  "a company No project thread is never in Default, not even while it joins the shared home",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        const check = yield* makeWorkspaceThreadListFilter;
        const projects = yield* ProjectService;
        const seenFrom = (caller: string, threadId: string) =>
          check(projects, LOCAL, w.threads.get(caller), [w.threads.get(threadId)!]).pipe(
            Effect.map((found) => found.length === 1),
          );
        // A Default thread and a Studio thread share the one home; each is visible only to its own.
        w.patch("in-other", { projectId: ProjectId.make("studio-app") });
        w.projects.push(shellOf(ProjectId.make("studio-app"), "/studio/app"));
        let seenInPersonalAfterJoin = true;
        w.control.afterAdopt = Effect.gen(function* () {
          seenInPersonalAfterJoin = yield* seenFrom("in-personal", "in-company");
        }).pipe(Effect.orDie);
        yield* move(destination("in-company"), moveSession);
        expect(seenInPersonalAfterJoin).toBe(false);
        w.control.afterAdopt = Effect.void;
        yield* move(destination("in-personal", "personal"), moveSession);
        expect(w.threads.get("in-company")?.projectId).toBe(scratch);
        expect(w.threads.get("in-personal")?.projectId).toBe(scratch);
        expect(yield* readScratchOwners).toMatchObject({ "in-company": "studio" });
        expect(yield* seenFrom("in-personal", "in-company")).toBe(false);
        expect(yield* seenFrom("in-company", "in-personal")).toBe(false);
        expect(yield* seenFrom("in-company", "in-company")).toBe(true);
        expect(yield* seenFrom("in-personal", "in-personal")).toBe(true);
        expect(yield* seenFrom("in-other", "in-company")).toBe(true);
        expect(w.control.homes).toBe(0);
        expect(w.projects).toHaveLength(5);
      }),
    );
  },
);

it.effect("retags No project on the same machine and updates workspace visibility", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [studio] });
      yield* saveDesignations("personal", { main: id("in-scratch"), projects: {} });
      const check = yield* makeWorkspaceThreadListFilter;
      const projects = yield* ProjectService;
      const visible = (caller: string) =>
        check(projects, LOCAL, w.threads.get(caller), [w.threads.get("in-scratch")!]);
      const input = destination("in-scratch");
      const roles = [{ role: "main", workspace: "Default" }];
      expect(yield* visible("in-personal")).toHaveLength(1);
      expect(yield* plan(input, moveSession)).toMatchObject({
        mode: "refused",
        reason:
          "Only a confirmed device of the person can move a main orchestrator to another workspace.",
      });
      expect(yield* Effect.flip(move(input, moveSession))).toMatchObject({
        message:
          "Only a confirmed device of the person can move a main orchestrator to another workspace.",
      });
      expect(yield* plan(input, personMoveSession)).toEqual({ mode: "move", endedRoles: roles });
      yield* move(input, personMoveSession);
      expect(yield* readScratchOwners).toMatchObject({ "in-scratch": "studio" });
      expect(w.threads.get("in-scratch")).toMatchObject({
        projectId: scratch,
        worktreePath: "/scratch/f1",
      });
      expect(w.commands).toEqual([]);
      expect((yield* yield* designatedThreads).has(id("in-scratch"))).toBe(false);
      expect(yield* visible("in-personal")).toEqual([]);
      w.projects.push(shellOf(ProjectId.make("studio-app"), "/studio/app"));
      w.patch("in-other", { projectId: ProjectId.make("studio-app") });
      expect(yield* visible("in-other")).toHaveLength(1);
      yield* move(destination("in-scratch", "personal"), moveSession);
      expect(yield* readScratchOwners).toMatchObject({ "in-scratch": "personal" });
      expect(yield* visible("in-personal")).toHaveLength(1);
    }),
  );
});

it.effect(
  "uses the current workspace when a previously retagged thread returns to No project",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        const threadId = id("in-scratch");
        yield* move(destination(threadId), moveSession);
        yield* move({ threadId, projectId: personal }, moveSession);
        yield* move({ threadId, projectId: null }, moveSession);
        expect(yield* readScratchOwners).toMatchObject({ "in-scratch": "personal" });
        expect(w.threads.get(threadId)?.projectId).toBe(scratch);
      }),
    );
  },
);

const legacy = ProjectId.make("legacy-scratch");
const earlierRoots = [
  { name: "a POSIX earlier root", root: "/home/user-a/.t3/scratch", sep: "/", flagged: true },
  {
    name: "a Windows earlier root",
    root: "C:\\Users\\user-a\\.t3\\scratch",
    sep: "\\",
    flagged: true,
  },
  {
    name: "an earlier root the flag missed",
    root: "C:\\Users\\user-a\\.t3\\scratch",
    sep: "\\",
    flagged: false,
  },
] as const;
/** A thread in an earlier No project root, in the folder No project made for it there. */
const earlierWorld = (sample: (typeof earlierRoots)[number]) => {
  const w = world();
  w.projects.push({
    ...shellOf(legacy, sample.root),
    ...(sample.flagged ? { legacyScratch: true as const } : {}),
  });
  const folder = `${sample.root}${sample.sep}2026-11-25-notes-oldnotes`;
  w.threads.set("old-notes", {
    ...liveThreadShell(id("old-notes")),
    projectId: legacy,
    worktreePath: folder,
    status: "idle",
  });
  const landed = () => {
    expect(w.projects).toHaveLength(5);
    expect(w.threads.get("old-notes")).toMatchObject({ projectId: scratch, worktreePath: folder });
    expect(w.control.folders).toBe(0);
    expect(w.commands).toEqual([
      expect.objectContaining({ type: "thread.project.adopt-folder", projectId: scratch, folder }),
    ]);
  };
  return { w, landed };
};

it.effect(
  "a failed join of the home gives a No project thread of an earlier root its owner back",
  () => {
    const w = world({ failAdopt: true });
    w.projects.push({ ...shellOf(legacy, "/old/scratch"), legacyScratch: true as const });
    for (const name of ["old-unowned", "old-company"])
      w.threads.set(name, {
        ...liveThreadShell(id(name)),
        projectId: legacy,
        worktreePath: `/old/scratch/2026-11-25-${name}`,
        status: "idle",
      });
    w.projects.push(shellOf(ProjectId.make("studio-app"), "/studio/app"));
    w.patch("in-other", { projectId: ProjectId.make("studio-app") });
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        yield* recordScratchOwner(id("old-company"), companyWorkspaceId);
        const check = yield* makeWorkspaceThreadListFilter;
        const projects = yield* ProjectService;
        const inStudio = (name: string) =>
          check(projects, LOCAL, w.threads.get("in-other"), [w.threads.get(name)!]);
        for (const name of ["old-unowned", "old-company"]) {
          const error = yield* move(destination(name), moveSession).pipe(Effect.flip);
          expect(error.message).toContain("Could not move the thread.");
          expect(w.threads.get(name)?.projectId).toBe(legacy);
          expect(yield* inStudio(name)).toEqual([]);
        }
        expect(yield* readScratchOwners).toEqual({ "old-company": companyWorkspaceId });
      }),
    );
  },
);

it.effect.each(earlierRoots)(
  "a No project thread in $name moves to another workspace's No project",
  (sample) => {
    const { w, landed } = earlierWorld(sample);
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        const input = destination("old-notes");
        expect(yield* plan(input, moveSession)).toMatchObject({ mode: "move" });
        yield* move(input, moveSession);
        expect(yield* readScratchOwners).toMatchObject({ "old-notes": "studio" });
        landed();
      }),
    );
  },
);

/** A folder in an earlier root that No project did not name for this thread, such as one renamed by hand. */
const renamedWorld = (sample: (typeof earlierRoots)[number]) => {
  const { w } = earlierWorld(sample);
  const folder = `${sample.root}${sample.sep}Notes, renamed by hand`;
  w.patch("old-notes", { worktreePath: folder });
  const kept = () => {
    expect(w.threads.get("old-notes")?.worktreePath).toBe(folder);
    expect(w.control.folders).toBe(0);
  };
  return { w, kept };
};

it.effect.each(earlierRoots)(
  "a thread in a folder of $name keeps that exact folder moving into No project here or elsewhere",
  (sample) => {
    const here = renamedWorld(sample);
    const elsewhere = renamedWorld(sample);
    return Effect.gen(function* () {
      yield* here.w.run(
        Effect.gen(function* () {
          yield* move({ threadId: id("old-notes"), projectId: null });
          here.kept();
        }),
      );
      yield* elsewhere.w.run(
        Effect.gen(function* () {
          yield* Workspaces.put({ workspaces: [studio] });
          const moving = move(destination("old-notes"), moveSession);
          // A root the flag missed is not known as No project, so that move may be refused instead;
          // either way the folder stays exactly as it was.
          yield* sample.flagged ? moving : moving.pipe(Effect.ignore);
          elsewhere.kept();
        }),
      );
    });
  },
);

it.effect.each(earlierRoots)(
  "a No project thread in $name moves into this workspace's No project with its folder",
  (sample) => {
    const { w, landed } = earlierWorld(sample);
    return w.run(
      Effect.gen(function* () {
        const input = { threadId: id("old-notes"), projectId: null };
        expect(yield* plan(input)).toMatchObject({ mode: "move" });
        yield* move(input);
        landed();
      }),
    );
  },
);

it.effect("refuses different machines, and sessions without access to both workspaces", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({
        workspaces: [
          studio,
          {
            ...studio,
            id: "inaccessible",
            name: "Inaccessible",
            kind: "enterprise",
            relay: { origin: "https://other.example.test", displayName: "Inaccessible" },
          },
        ],
      });
      const cases = [
        {
          input: destination("in-scratch", studio.id, EnvironmentId.make("remote")),
          session: moveSession,
          reason: "Different machine",
        },
        {
          input: destination("in-scratch"),
          session: { scopes: [AuthOrchestrationOperateScope] },
          reason: "This session cannot move threads between those workspaces.",
        },
        {
          input: destination("in-scratch", "inaccessible"),
          session: moveSession,
          reason: "This session cannot move threads between those workspaces.",
        },
      ];
      for (const { input, session, reason } of cases) {
        expect(yield* plan(input, session)).toMatchObject({ mode: "refused", reason });
        expect(yield* Effect.flip(move(input, session))).toMatchObject({ message: reason });
      }
      expect(w.commands).toEqual([]);
      expect(w.projects).toHaveLength(4);
      expect(yield* readScratchOwners).toEqual({});
    }),
  );
});

it.effect("cannot bypass workspace access by calling copy directly", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const target = ProjectId.make("studio-app");
      w.projects.push(shellOf(target, "/studio/app"));
      yield* Workspaces.put({ workspaces: [studio] });
      const error = yield* Effect.flip(
        copy({ threadId: id("in-personal"), projectId: target }, "person", {
          scopes: [AuthOrchestrationOperateScope],
        }),
      );
      expect(error.message).toBe("This session cannot move threads between those workspaces.");
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect(
  "rejects orchestrator move-in when a scheduled agent invocation has no person session",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const input = {
          action: "set",
          relayOrigin,
          threadId: id("in-personal"),
          moveIn: true,
        } as const;
        expect(yield* Effect.flip(selection(input))).toHaveProperty(
          "message",
          "This session cannot move threads between those workspaces.",
        );
        expect(
          yield* Effect.flip(
            orchestratorHandler(id("in-company"), {
              action: "set",
              threadId: id("in-personal"),
              moveIn: true,
            }).pipe(
              Effect.provideService(McpInvocationContext, {
                environmentId: LOCAL,
                capabilities: new Set(["orchestration"] as const),
                issuedAt: 0,
                requestNamespace: "scheduled-task:daily",
                thread: {
                  threadId: id("in-company"),
                  providerSessionId: "scheduled",
                  providerInstanceId: w.threads.get("in-company")!.providerInstanceId,
                },
                client: undefined,
              }),
            ),
          ),
        ).toHaveProperty(
          "message",
          "Only a confirmed device of the person can change the main orchestrator.",
        );
        expect(
          yield* Effect.flip(moveThread({ threadId: id("in-personal"), projectId: company })),
        ).toHaveProperty("message", "This session cannot move threads between those workspaces.");
        expect(w.commands).toEqual([]);
      }),
    );
  },
);

it.effect("refuses to move a No project thread while its ownership cannot be read", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [studio] });
      yield* (yield* FileSystem.FileSystem).writeFileString(
        (yield* Workspaces.workspacesFilePath).replace(/workspaces\.json$/, "scratch-owners.json"),
        "{broken",
      );
      const reason =
        "This machine's workspace records (workspaces.json or scratch-owners.json) could not be read. Repair them before moving threads.";
      expect(yield* plan(destination("in-scratch"))).toMatchObject({ mode: "refused", reason });
      expect(yield* Effect.flip(move(destination("in-scratch")))).toHaveProperty("message", reason);
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("refuses to move a No project thread whose owner was lost, until it is assigned", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [studio] });
      yield* (yield* FileSystem.FileSystem).writeFileString(
        (yield* Workspaces.workspacesFilePath).replace(/workspaces\.json$/, "scratch-owners.json"),
        JSON.stringify({ "in-scratch": "unassigned" }),
      );
      const denied = "This session cannot move threads between those workspaces.";
      expect(yield* plan(destination("in-scratch"))).toMatchObject({
        mode: "refused",
        reason: denied,
      });
      expect(yield* Effect.flip(move(destination("in-scratch")))).toHaveProperty("message", denied);
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a losing claim blocks a move only until the withdrawal is recorded", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const threadId = id("in-company");
      const input = { threadId, projectId: personal };
      const result = (claimants: string[]) =>
        Effect.succeed({
          outcome: "incomplete" as const,
          status: {
            availability: "available" as const,
            viewer: "me",
            lease: {
              holder: "other",
              state: claimants.length > 1 ? "conflict" : "active",
              since: null,
              claimants,
            },
            lastRelease: null,
            actions: { take: false, release: false, finish: false, withdraw: true },
            busy: false,
          },
        });
      yield* withThreadLeaseLock(trackThreadTake(ref, threadId, result(["other", "Me"])));
      expect(yield* Effect.flip(move(input))).toHaveProperty("message", "Release the task first");
      yield* trackThreadRelease(ref, result(["other"]));
      yield* move(input);
      expect(w.threads.get(threadId)?.projectId).toBe(personal);
    }),
  );
});

it.effect("a held company lease blocks the move until release", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const threadId = id("in-company");
      yield* withThreadLeaseLock(
        trackThreadTake(ref, threadId, Effect.succeed({ outcome: "taken", status: {} as never })),
      );
      const input = { threadId, projectId: personal };
      expect(yield* Effect.flip(move(input))).toHaveProperty("message", "Release the task first");
      expect(w.commands).toEqual([]);
      yield* trackThreadRelease(ref, Effect.succeed({ outcome: "released", status: {} as never }));
      yield* move(input);
      expect(w.threads.get(threadId)?.projectId).toBe(personal);
    }),
  );
});

it.effect("scratch promotion cannot move a named workspace's thread into Default", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [studio] });
      yield* recordScratchOwner(id("in-scratch"), studio.id);
      const promotion = Effect.flatMap(ThreadWorkspaceService, (service) =>
        service.promote({ threadId: id("in-scratch") }),
      ).pipe(Effect.provide(promotionGuard));
      expect(yield* Effect.flip(promotion)).toHaveProperty(
        "message",
        "This session cannot move threads between those workspaces.",
      );
      expect(w.control.promoted).toBe(false);
    }),
  );
});

it.effect("upstream's Move to project keeps a company thread in its workspace", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [studio] });
      const moveTo = (projectId: ProjectId) =>
        Effect.flatMap(ThreadWorkspaceService, (service) =>
          service.moveWorkspace({
            threadId: id("in-company"),
            target: { type: "project", projectId },
          }),
        ).pipe(Effect.provide(promotionGuard));
      expect(yield* Effect.flip(moveTo(personal))).toHaveProperty(
        "message",
        "This session cannot move threads between those workspaces.",
      );
      expect(w.control.moved).toBe(false);
      yield* moveTo(other);
      expect(w.control.moved).toBe(true);
    }),
  );
});

it.live(
  "an agent's move to No project answers promptly on a machine with an Enterprise entry it never joined",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const deleted = Array.from({ length: 8 }, (_, index) => ({
          id: `solo-${index}`,
          name: `Old ${index}`,
          kind: "solo" as const,
          deleted: true,
          projectKeys: [],
          updatedAt: "2026-11-20T00:00:00Z",
        }));
        const neverJoined = {
          id: "ent-1111111111111111",
          name: "Never joined",
          kind: "enterprise" as const,
          updatedAt: "2026-11-21T00:00:00Z",
          projectKeys: ["a", "b", "c", "d", "e", "f"].map((key) => `repo:example/${key}`),
          relay: { origin: "https://never-joined.example", displayName: "Never joined" },
        };
        yield* fs.writeFileString(
          yield* Workspaces.workspacesFilePath,
          JSON.stringify({ workspaces: [...deleted, neverJoined] }),
        );
        const own = (caller: string) =>
          moveHandler(id(caller), { action: "move", projectId: null }).pipe(
            Effect.timeout("2 seconds"),
            Effect.flip,
          );
        expect(yield* own("in-scratch")).toHaveProperty("message", "This thread is already there.");
        expect(w.commands).toEqual([]);
        yield* moveHandler(id("in-personal"), { action: "move", projectId: null }).pipe(
          Effect.timeout("2 seconds"),
        );
        expect(w.threads.get("in-personal")?.projectId).toBe(scratch);
      }),
    );
  },
);

describe("upstream's Move to project, under the Hub's thread-move rules", () => {
  const moveVia = (target: ThreadWorkspaceDestination, thread = "in-company") =>
    Effect.flatMap(ThreadWorkspaceService, (service) =>
      service.moveWorkspace({ threadId: id(thread), target }),
    ).pipe(Effect.provide(promotionGuard));

  it.effect("keeps a company thread the company's when it moves to No project", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        yield* moveVia({ type: "scratch" });
        expect(w.control.moved).toBe(true);
        expect((yield* readScratchOwners)[id("in-company")]).toBe(companyWorkspaceId);
      }),
    );
  });

  it.effect("sends a company thread to a folder only through Move to workspace", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        expect(
          (yield* Effect.flip(moveVia({ type: "directory", path: "/home/me/app" }))).message,
        ).toContain("Move to workspace");
        expect(w.control.moved).toBe(false);
      }),
    );
  });

  it.effect("refuses a folder repair while another thread in the project holds a lease", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* Workspaces.put({ workspaces: [studio] });
        yield* withThreadLeaseLock(
          trackThreadTake(
            ref,
            id("busy"),
            Effect.succeed({ outcome: "taken", status: {} as never }),
          ),
        );
        expect(
          (yield* Effect.flip(moveVia({ type: "project-directory", path: "/company/app2" })))
            .message,
        ).toBe("Release the task first");
        expect(w.control.moved).toBe(false);
        yield* trackThreadRelease(
          ref,
          Effect.succeed({ outcome: "released", status: {} as never }),
        );
        yield* moveVia({ type: "project-directory", path: "/company/app2" });
        expect(w.control.moved).toBe(true);
      }),
    );
  });
});

describe("a thread handed to another machine keeps its workspace and its task", () => {
  const REMOTE = EnvironmentId.make("remote");
  const SENDER = EnvironmentId.make("sender");
  const remoteProject = ProjectId.make("remote-app");
  type Machine = string | { environmentId: string; revokedAt: string };
  const removed = (environmentId: string) => ({ environmentId, revokedAt: "2026-12-11T00:00:00Z" });
  const machines = (...environments: ReadonlyArray<Machine>) =>
    Layer.succeed(BanneretEnrolment.BanneretEnrolment, {
      ...BanneretEnrolment.BanneretEnrolment.defaultValue(),
      relay: () =>
        Effect.succeed({
          signedGet: () =>
            Effect.succeed({
              status: 200,
              body: {
                items: environments.map((row) =>
                  typeof row === "string" ? { environmentId: row } : row,
                ),
              },
            }),
        } as never),
    });
  const optionFor = (workspaceRoot: string) =>
    ({
      environmentId: REMOTE,
      label: "Remote",
      projectId: null,
      reason: null,
      projectChoices: [{ id: remoteProject, title: "Remote app", workspaceRoot }],
    }) as const;
  /** Upstream's handoff, which only records what it was asked to start. */
  const upstream = (workspaceRoot: string) => {
    const started: Array<string> = [];
    const service = {
      options: () => Effect.succeed([optionFor(workspaceRoot)]),
      start: (input: { readonly threadId: string }) =>
        Effect.sync(() => {
          started.push(input.threadId);
          return {} as never;
        }),
    } as never;
    return { started, service };
  };
  const start = (
    workspaceRoot: string,
    input: { projectId?: ProjectId | undefined } = {},
    thread = "in-company",
    inCompany: ReadonlyArray<Machine> = [REMOTE],
    author: "user" | "agent" = "user",
  ) => {
    const inner = upstream(workspaceRoot);
    const run = Effect.flatMap(ThreadHandoff, (handoff) =>
      handoff.start({ threadId: id(thread), environmentId: REMOTE, ...input }),
    ).pipe(
      Effect.provideService(VerifiedInputAuthor, author),
      Effect.provide(
        handoffGuard.pipe(
          Layer.provide(
            Layer.mergeAll(Layer.succeed(ThreadHandoff, inner.service), machines(...inCompany)),
          ),
        ),
      ),
    );
    return { run, started: inner.started };
  };
  const joinedRemote = Workspaces.put({
    workspaces: [
      {
        id: companyWorkspaceId,
        name: "Company",
        kind: "enterprise",
        updatedAt: "2026-11-21T00:00:00Z",
        projectKeys: [
          "path:local:/company/app",
          "path:local:/company/other",
          `path:${REMOTE}:/company/remote`,
        ],
        relay: { origin: relayOrigin, displayName: "Company" },
      },
    ],
  });

  it.effect("refuses to start while the thread holds a task lease", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const threadId = id("in-company");
        yield* withThreadLeaseLock(
          trackThreadTake(ref, threadId, Effect.succeed({ outcome: "taken", status: {} as never })),
        );
        const attempt = start("/company/remote", { projectId: remoteProject });
        expect((yield* Effect.flip(attempt.run)).message).toBe("Release the task first");
        expect(attempt.started).toEqual([]);
        yield* trackThreadRelease(
          ref,
          Effect.succeed({ outcome: "released", status: {} as never }),
        );
        yield* start("/company/remote", { projectId: remoteProject }).run;
      }),
    );
  });

  it.effect("starts into a project its workspace owns, not into another workspace's", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const mine = start("/company/remote", { projectId: remoteProject });
        yield* mine.run;
        expect(mine.started).toEqual(["in-company"]);
        const elsewhere = start("/me/remote", { projectId: remoteProject });
        expect((yield* Effect.flip(elsewhere.run)).message).toBe(
          "That project belongs to another workspace.",
        );
        expect(elsewhere.started).toEqual([]);
      }),
    );
  });

  it.effect("refuses a project outside the thread's repository for a company thread", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const other = start("/company/remote", { projectId: ProjectId.make("unrelated") });
        expect((yield* Effect.flip(other.run)).message).toContain("stays in its workspace");
        expect(other.started).toEqual([]);
      }),
    );
  });

  it.effect("keeps a company's thread out of a new project, which would be nobody's", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const move = start("/company/remote", {
          projectId: ProjectId.make("banneret:new-project:Shop"),
        });
        expect((yield* Effect.flip(move.run)).message).toContain("stays in its workspace");
        expect(move.started).toEqual([]);
      }),
    );
  });

  it.effect("lets a thread in a project continue in the other machine's No project", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        // The receiver still holds a company's thread to that company.
        const move = start("/company/remote", {
          projectId: ProjectId.make("banneret:no-project"),
        });
        yield* move.run;
        expect(move.started).toEqual(["in-company"]);
      }),
    );
  });

  it.effect("offers a company's No project thread only machines in that company", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        yield* recordScratchOwner(id("in-scratch"), companyWorkspaceId);
        expect(yield* offeredFor("in-scratch", [], [REMOTE, removed(REMOTE)])).toMatchObject({
          projectId: "banneret:no-project",
          reason: null,
        });
        expect(yield* offeredFor("in-scratch", [], [SENDER, removed(REMOTE)])).toMatchObject({
          projectId: null,
          projectSelectionRequired: false,
          reason: "Remote is not in Company, so this thread cannot move there.",
        });
        // A company project's thread is held to the same rule for the other machine's No project.
        expect(yield* offeredFor("in-company", listed, [SENDER])).toMatchObject({
          projectChoices: [],
          reason: "Remote is not in Company, so this thread cannot move there.",
        });
      }),
    );
  });

  it.effect(
    "refuses to send a company's thread to a machine outside it, before anything is sent",
    () => {
      const w = world();
      return w.run(
        Effect.gen(function* () {
          yield* joinedRemote;
          yield* recordScratchOwner(id("in-scratch"), companyWorkspaceId);
          const outside = start("/company/remote", {}, "in-scratch", [SENDER, removed(REMOTE)]);
          expect((yield* Effect.flip(outside.run)).message).toBe(
            "That machine is not in Company, so this thread cannot move there.",
          );
          expect(outside.started).toEqual([]);
          const intoNoProject = start(
            "/company/remote",
            { projectId: ProjectId.make("banneret:no-project") },
            "in-company",
            [SENDER],
          );
          expect((yield* Effect.flip(intoNoProject.run)).message).toContain("is not in Company");
          expect(intoNoProject.started).toEqual([]);
          const inside = start("/company/remote", {}, "in-scratch", [REMOTE]);
          yield* inside.run;
          expect(inside.started).toEqual(["in-scratch"]);
        }),
      );
    },
  );

  it.effect("asks again for the same move in a later turn after a Deny", () => {
    const w = world();
    return w.run(
      Effect.scoped(
        Effect.gen(function* () {
          yield* joinedRemote;
          const here = yield* (yield* ServerEnvironment).getEnvironmentId;
          const keys: Array<string> = [];
          // The person's answer is Deny: the card is closed and nothing moves.
          yield* registerSensitiveCards(here, (card) =>
            Effect.sync(() => {
              keys.push(card.key);
              return false;
            }),
          );
          const asked = (turn: string) => {
            w.patch("in-company", { activeRunId: RunId.make(turn) });
            const attempt = start(
              "/company/remote",
              { projectId: remoteProject },
              "in-company",
              [REMOTE],
              "agent",
            );
            return attempt.run.pipe(
              Effect.provideService(WorkspacePolicySource, () => ({
                approvals: listAsks("banneret_thread_move"),
              })),
              Effect.flip,
            );
          };
          yield* asked("turn-1");
          yield* asked("turn-1");
          yield* asked("turn-2");
          expect(keys).toHaveLength(3);
          // The same call in the same turn is the same card; a later turn's call is a new one.
          expect(keys[1]).toBe(keys[0]);
          expect(keys[2]).not.toBe(keys[0]);
        }),
      ),
    );
  });

  const choice = (id: string, workspaceRoot?: string) => ({
    id: ProjectId.make(id),
    title: id,
    ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
  });
  /** What a machine lists for a thread with no Git remote. */
  const listed = [
    choice("theirs", "/company/remote"),
    choice("mine", "/me/remote"),
    choice("solo", "/solo/remote"),
    choice("banneret:no-project"),
    choice("banneret:new-project:Shop"),
  ];
  const offeredFor = (
    thread: string,
    projectChoices = listed,
    inCompany: ReadonlyArray<Machine> = [REMOTE],
  ) =>
    Effect.flatMap(ThreadHandoff, (handoff) => handoff.options(id(thread))).pipe(
      Effect.provide(
        handoffGuard.pipe(
          Layer.provide(
            Layer.mergeAll(
              machines(...inCompany),
              Layer.succeed(ThreadHandoff, {
                options: () =>
                  Effect.succeed([
                    {
                      environmentId: REMOTE,
                      label: "Remote",
                      projectId: null,
                      reason: "Choose the destination project for this thread.",
                      projectSelectionRequired: true,
                      projectChoices,
                    },
                  ]),
              } as never),
            ),
          ),
        ),
      ),
      Effect.map(([option]) => ({
        ...option,
        projectChoices: option?.projectChoices?.map((entry) => entry.id),
      })),
    );
  const solo = (...projectKeys: ReadonlyArray<string>) =>
    Effect.flatMap(joinedRemote, () =>
      Workspaces.put({
        workspaces: [
          {
            id: "solo-side",
            name: "Side work",
            kind: "solo",
            updatedAt: "2026-11-22T00:00:00Z",
            projectKeys: ["path:local:/me/app", ...projectKeys],
          },
        ],
      }),
    );

  it.effect("lists only the destinations that keep the thread in its workspace", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        expect(yield* offeredFor("in-company")).toMatchObject({
          projectChoices: ["theirs", "banneret:no-project"],
          projectChoicesComplete: true,
        });
        // A Default thread: every project but the company's.
        expect(yield* offeredFor("in-personal")).toMatchObject({
          projectChoices: ["mine", "solo", "banneret:no-project", "banneret:new-project:Shop"],
          projectChoicesComplete: true,
        });
      }),
    );
  });

  it.effect("offers a Solo thread its workspace's projects there, and not No project", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* solo(`path:${REMOTE}:/solo/remote`);
        expect(yield* offeredFor("in-personal")).toMatchObject({
          projectChoices: ["solo"],
          projectChoicesComplete: true,
          projectSelectionRequired: true,
        });
      }),
    );
  });

  it.effect("says why when the other machine has nothing the thread may go to", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* solo();
        expect(yield* offeredFor("in-personal")).toMatchObject({
          projectChoices: [],
          projectChoicesComplete: true,
          projectSelectionRequired: false,
          reason: "None of the projects there is in Side work. Add one to that workspace first.",
        });
      }),
    );
  });

  it.effect("leaves a Default thread's list open to what the app knows when nothing is cut", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const option = yield* offeredFor("in-personal", [choice("mine", "/me/remote")]);
        expect(option.projectChoices).toEqual(["mine"]);
        expect(option).not.toHaveProperty("projectChoicesComplete");
      }),
    );
  });

  const land = (
    projectRoot: string,
    from: EnvironmentId | null,
    listed: ReadonlyArray<Machine>,
    workspaceId: string | null = null,
    claimKeys: ReadonlyArray<string> = [],
  ) =>
    guardHandoffImport(
      { id: company, workspaceRoot: projectRoot, repositoryIdentity: null },
      { environmentId: from, workspaceId, claimKeys },
      { environmentId: EnvironmentId.make("local") },
    ).pipe(Effect.provide(machines(...listed)));

  it.effect("takes a company project's thread only from a machine its relay lists", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* land("/company/app", SENDER, [SENDER], companyWorkspaceId);
        const revoked = yield* Effect.flip(
          land("/company/app", SENDER, [removed(SENDER)], companyWorkspaceId),
        );
        expect(revoked.code).toBe("capability_denied");
        const stranger = yield* Effect.flip(
          land("/company/app", EnvironmentId.make("stranger"), [SENDER], companyWorkspaceId),
        );
        expect(stranger.message).toContain("Company");
        expect(stranger.code).toBe("capability_denied");
      }),
    );
  });

  it.effect("takes a Default project's thread from any linked machine", () => {
    const w = world();
    return w.run(land("/me/app", EnvironmentId.make("stranger"), []));
  });

  it.effect("refuses a company's thread into Default or another company's project", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        yield* land("/company/app", SENDER, [SENDER], companyWorkspaceId);
        const intoPersonal = yield* Effect.flip(
          land("/me/app", SENDER, [SENDER], companyWorkspaceId),
        );
        expect(intoPersonal.code).toBe("capability_denied");
        const intoOther = yield* Effect.flip(
          land("/company/app", SENDER, [SENDER], "ent-1111111111111111"),
        );
        expect(intoOther.code).toBe("capability_denied");
      }),
    );
  });

  it.effect("takes a person's own thread from a company's machine, or one nobody can name", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        yield* land("/me/app", SENDER, [SENDER]);
        yield* land("/me/app", null, []);
        // Not into a company's project, and not out of a folder this machine knows a company owns.
        expect((yield* Effect.flip(land("/company/app", SENDER, [SENDER]))).message).toContain(
          "This project belongs to Company",
        );
        const claimed = yield* Effect.flip(
          land("/me/app", REMOTE, [REMOTE], null, [`path:${REMOTE}:/company/remote`]),
        );
        expect(claimed.message).toContain("comes from belongs to Company");
        // The company's claim from a machine nobody can name.
        const unnamed = yield* Effect.flip(
          land("/company/app", null, [SENDER], companyWorkspaceId),
        );
        expect(unnamed.code).toBe("capability_denied");
      }),
    );
  });

  it.effect("names the sending machine from the link here, not from the payload", () => {
    const w = world();
    const imported: Array<unknown> = [];
    const importing = importLayer.pipe(
      Layer.provide(
        Layer.succeed(ThreadImportService, {
          importThread: (input: unknown) => Effect.sync(() => imported.push(input)),
        } as never),
      ),
    );
    return w.run(
      Effect.scoped(
        Effect.gen(function* () {
          const database = yield* Layer.build(Sqlite.layerMemory);
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
            issued_at, expires_at) VALUES ('link', 'mcp-client', '', 'bearer-access-token', 'T3 Code',
            '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
            yield* bindPeerLinkEnvironment("link", {
              peerLink: true,
              redirectUri: `http://127.0.0.1/t3code-peer-link?environment=${SENDER}`,
            });
          }).pipe(Effect.provideContext(database));
          const importFrom = (
            claimed: EnvironmentId,
            workspaceId?: string | null,
            into: ProjectId = company,
          ) =>
            Effect.gen(function* () {
              const service = yield* ThreadImportService;
              return yield* service.importThread({
                source: {
                  environmentId: claimed,
                  threadId: id("there"),
                  handoffId: "h",
                  ...(workspaceId === undefined ? {} : { workspaceId }),
                },
                projectId: into,
                continuationPrompt: "Carry on.",
                linkOrigin: { sessionId: "link", label: "Link" },
              } as never);
            }).pipe(
              Effect.provide(
                Layer.mergeAll(importing, machines(SENDER), Layer.succeedContext(database)),
              ),
            );
          // The link was paired as the sender; a payload naming another machine is refused.
          const lying = yield* Effect.flip(importFrom(EnvironmentId.make("stranger"), null));
          expect(lying.message).toContain("not the one this link was made with");
          // The company's claim from the machine the link names lands.
          yield* importFrom(SENDER, companyWorkspaceId);
          expect(imported).toHaveLength(1);
          // A company's own thread continues as before.
          expect(imported[0]).toMatchObject({ continuationPrompt: "Carry on." });
          // The receiver refuses a company's thread into a Default project on its own, in plain words, and
          // imports nothing: the sender's word that it checked is not taken.
          const intoPersonal = yield* Effect.flip(importFrom(SENDER, companyWorkspaceId, personal));
          expect(intoPersonal).toMatchObject({
            code: "capability_denied",
            message: "This thread belongs to a company workspace and cannot land in this project.",
          });
          expect(imported).toHaveLength(1);
          // A thread that is the person's own does not land in the company's project, and neither
          // does one that names no owner. The same machine's own thread lands in a Default project.
          for (const claim of [null, undefined]) {
            const refusal = yield* Effect.flip(importFrom(SENDER, claim));
            expect(refusal).toMatchObject({ code: "capability_denied" });
          }
          expect(imported).toHaveLength(1);
          yield* importFrom(SENDER, null, personal);
          expect(imported).toHaveLength(2);
        }),
      ),
    );
  });

  it.effect("a Default thread from a company's machine lands as the person's own", () => {
    const w = world();
    const laptop = EnvironmentId.make("environment:laptop");
    const received: Array<{ continuationPrompt?: string }> = [];
    // What ThreadImportService derives for this source (pinned in its own test).
    const landedId = ThreadId.make("thread:import:deb4ad3c9dae457e905c97a2fab64bee");
    const importing = importLayer.pipe(
      Layer.provide(
        Layer.succeed(ThreadImportService, {
          importThread: (input: { projectId: ProjectId; continuationPrompt?: string }) =>
            Effect.sync(() => {
              received.push(input);
              w.threads.set(landedId, {
                ...liveThreadShell(landedId),
                projectId: input.projectId,
                status: "idle",
              });
              return { threadId: landedId };
            }),
        } as never),
      ),
    );
    return w.run(
      Effect.scoped(
        Effect.gen(function* () {
          const database = yield* Layer.build(Sqlite.layerMemory);
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
            issued_at, expires_at) VALUES ('link', 'mcp-client', '', 'bearer-access-token', 'T3 Code',
            '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
            yield* bindPeerLinkEnvironment("link", {
              peerLink: true,
              redirectUri: `http://127.0.0.1/t3code-peer-link?environment=${laptop}`,
            });
          }).pipe(Effect.provideContext(database));
          yield* Effect.gen(function* () {
            const service = yield* ThreadImportService;
            yield* service.importThread({
              source: {
                environmentId: laptop,
                threadId: ThreadId.make("thread:on-the-laptop"),
                handoffId: "handoff-1",
                workspaceId: null,
              },
              projectId: scratch,
              title: "Moved thread",
              continuationPrompt: "Carry on.",
              linkOrigin: { sessionId: "link", label: "Link" },
            } as never);
          }).pipe(
            Effect.provide(
              Layer.mergeAll(importing, machines(laptop), Layer.succeedContext(database)),
            ),
          );
          // It is in Default, and its agent carries on.
          expect(received.map((input) => input.continuationPrompt)).toEqual(["Carry on."]);
          expect(yield* readScratchWorkspaceId(landedId)).toBeNull();
        }),
      ),
    );
  });

  /** The import as upstream sends it, through the departure check; resolves to what the receiver gets. */
  const sent: Array<{ source: { threadId: string; workspaceId: string | null } }> = [];
  const sendImport = (threadId: ThreadId) =>
    Effect.flatMap(PeerForwarding, (forwarding) =>
      forwarding.call({} as never, ProjectToolkit.tools.t3_thread_import, REMOTE, {
        source: { environmentId: SENDER, threadId, handoffId: "h", workspaceId: null },
      } as never),
    ).pipe(
      Effect.provide(
        departureForwarding.pipe(
          Layer.provide(
            Layer.succeed(PeerForwarding, {
              call: (_scope: unknown, _tool: unknown, _to: unknown, params: never) =>
                Effect.sync(() => {
                  sent.push(params);
                  return {} as never;
                }),
            } as never),
          ),
        ),
      ),
    );

  it.effect("refuses a task take once a move has passed its check, until the move ends", () => {
    const w = world();
    const thread = id("in-company");
    const take = withThreadLeaseLock(
      trackThreadTake(ref, thread, Effect.succeed({ outcome: "taken", status: {} as never })),
    );
    return w.run(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        // The move is departing; a person's take and the move's check both wait on the lock.
        w.patch("in-company", {
          handoff: { state: "departing", handoffId: "h", environmentId: "box", label: "Box" },
        } as never);
        const holding = yield* Effect.forkChild(withThreadLeaseLock(Deferred.await(gate)));
        yield* Effect.yieldNow;
        const checking = yield* Effect.forkChild(sendImport(thread));
        yield* Effect.yieldNow;
        const taking = yield* Effect.forkChild(Effect.flip(take));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(holding);
        yield* Fiber.join(checking);
        const refusal = yield* Fiber.join(taking);
        expect(refusal).toMatchObject({ detail: "This thread is moving to another machine" });
        // The move failed: the thread is free to take a task again.
        w.patch("in-company", {
          handoff: { state: "failed", handoffId: "h", environmentId: "box", label: "Box" },
        } as never);
        expect((yield* take).outcome).toBe("taken");
      }),
    );
  });

  it.effect("checks the lease as the import is sent, and sends the workspace it leaves", () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* joinedRemote;
        const thread = id("in-company");
        sent.length = 0;
        yield* sendImport(thread);
        yield* sendImport(id("in-personal"));
        expect(sent.map((input) => input.source.workspaceId)).toEqual([companyWorkspaceId, null]);
        yield* withThreadLeaseLock(
          trackThreadTake(ref, thread, Effect.succeed({ outcome: "taken", status: {} as never })),
        );
        const refused = yield* Effect.flip(sendImport(thread));
        expect(refused).toMatchObject({
          code: "capability_denied",
          message: "Release the task first",
        });
        expect(sent).toHaveLength(2);
        // The refusal is the move's own failure message, which the person reads on the thread. Once the
        // lease is released the same move goes through.
        yield* trackThreadRelease(
          ref,
          Effect.succeed({ outcome: "released", status: {} as never }),
        );
        yield* sendImport(thread);
        expect(sent).toHaveLength(3);
      }),
    );
  });
});
import { BANNERET_THREAD_MOVE_WS_METHODS } from "@t3tools/contracts";
import { everyToolAsks, listAsks } from "./safeguards.testkit.ts";

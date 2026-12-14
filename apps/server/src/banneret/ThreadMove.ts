import { createMoveWorktree, isMoveWorktreeFor, isUntouchedMoveWorktree } from "./moveWorktree.ts";
import { startMoveSetupScript, type MovedWorktree } from "./moveSetupScript.ts";
import { toolAsksFirst } from "./workspacePolicy.ts";
import { inputAuthor, VerifiedInputAuthor } from "./messageProvenance.ts";
import { requireNoThreadLease, withThreadLeaseLock } from "./lease/ThreadLeaseOwnership.ts";
import { withScratchWorkspace } from "./scratchCreation.ts";
import { cleanUpThreadScratchFolder, threadFolderMark } from "./scratchFolderCleanup.ts";
import { clearScratchOwner, moveScratchOwner, readScratchOwners } from "./ScratchOwnership.ts";
import { leaveForeignGroup } from "./threadGroupWorkspaces.ts";
import { isScratchThread } from "./scratchThread.ts";
// Banneret Hub: move a thread to another project, or copy it there (docs/hub/map/orchestrators.md).
// A move to a project's root in the thread's workspace is upstream's `moveWorkspace`. Every other
// move and copy is steps the same call can resume: folder, project, scheduled tasks. A failed project
// step puts the folder back and removes the worktree it made.
import {
  BANNERET_THREAD_MOVE_WS_METHODS,
  BanneretThreadMoveError,
  CommandId,
  ProjectId,
  ThreadId,
  type EndedOrchestratorRole,
  type LinkedMoveRolePlan,
  type OrchestrationV2ThreadShell,
  type ThreadMoveInput,
  type ThreadMovePlan,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  OrchestratorDispatchError,
  threadHasUnfinishedWork,
} from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { designationLock, dropThreadRoles, readDesignations } from "./OrchestratorState.ts";
import {
  authorizeWorkspaceTransfer,
  LinkedMoveWorkspace,
  workspaceDestination,
  type MoveSession,
} from "./workspaceThreadMove.ts";
import { SensitiveCallApproval, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import { loadScopes } from "./OrchestratorScope.ts";
import { linkedMoveRolesChanged } from "./linkedRoleApproval.ts";

const isDispatchError = Schema.is(OrchestratorDispatchError);
const refuse = (message: string) => new BanneretThreadMoveError({ message });

/** The text a person should read for a failed command. */
const reasonOf = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const cause = (error as { readonly cause?: unknown }).cause;
    if (typeof cause === "string") return cause;
    const message = (error as { readonly message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
};

const failed = (what: string) => (error: unknown) => refuse(`${what} ${reasonOf(error)}`);

interface Target {
  /** The project the thread lands in; for No project, the machine's scratch project. */
  readonly projectId: ProjectId;
  readonly scratch: boolean;
  readonly workspaceRoot: string;
  readonly title: string;
}

const resolveTarget = Effect.fn("BanneretThreadMove.resolveTarget")(function* (
  projectId: ProjectId | null,
  create: boolean,
) {
  const projects = yield* ProjectService;
  const folders = yield* ManagedProjectFolders;
  const scratchProjectId =
    projectId !== null && (yield* folders.isScratchProject(projectId))
      ? projectId
      : projectId === null
        ? create
          ? (yield* folders.ensureScratchProject.pipe(
              Effect.mapError(() => refuse("No project is not available on this machine.")),
            )).projectId
          : null
        : null;
  const id = projectId ?? scratchProjectId;
  if (id === null) return null;
  const project = yield* projects
    .getById(id)
    .pipe(Effect.mapError(() => refuse("Could not read the project.")));
  if (Option.isNone(project) || project.value.deletedAt !== null)
    return yield* refuse("That project no longer exists.");
  return {
    projectId: id,
    scratch: scratchProjectId !== null,
    workspaceRoot: project.value.workspaceRoot,
    title: scratchProjectId !== null ? "No project" : project.value.title,
  } satisfies Target;
});

/** Resolve the existing No project slot without bootstrapping it during planning. */
const linkedTargetProjectId = Effect.fnUntraced(function* (projectId: ProjectId | null) {
  if (projectId !== null) return projectId;
  const root = yield* (yield* ManagedProjectFolders).scratchRoot;
  if (Option.isNone(root)) return null;
  const path = yield* Path.Path;
  const projects = yield* (yield* ProjectService).listShells();
  return (
    projects.find((project) => path.resolve(project.workspaceRoot) === path.resolve(root.value))
      ?.id ?? null
  );
});

type LinkedMoveRoles = LinkedMoveRolePlan["rolesBeforeMove"];

const linkedRolePlan = Effect.fnUntraced(function* (threadId: ThreadId, target: ProjectId | null) {
  const designations = yield* readDesignations.pipe(
    Effect.mapError(failed("Could not read the thread's roles.")),
  );
  const rolesBeforeMove = Object.entries(designations).flatMap(
    ([workspaceId, { main, projects }]): LinkedMoveRoles => [
      ...(main === threadId ? [{ role: "main" as const, workspaceId }] : []),
      ...Object.entries(projects).flatMap(([projectId, holder]) =>
        holder === threadId
          ? [{ role: "project" as const, workspaceId, projectId: ProjectId.make(projectId) }]
          : [],
      ),
    ],
  );
  return {
    rolesBeforeMove,
    rolesToRemove: rolesBeforeMove
      .filter((slot) => slot.role === "project")
      .filter((slot) => slot.projectId !== target),
  } satisfies LinkedMoveRolePlan;
});

const roleSlot = (slot: LinkedMoveRoles[number]) =>
  JSON.stringify([slot.role, slot.workspaceId, slot.role === "project" ? slot.projectId : null]);

const sameRoles = (approved: LinkedMoveRoles, current: LinkedMoveRoles) => {
  const expected = approved.map(roleSlot).sort();
  const actual = current.map(roleSlot).sort();
  return (
    expected.length === actual.length && expected.every((slot, index) => slot === actual[index])
  );
};

const sameRolePlan = (approved: LinkedMoveRolePlan, current: LinkedMoveRolePlan) =>
  sameRoles(approved.rolesBeforeMove, current.rolesBeforeMove) &&
  sameRoles(approved.rolesToRemove, current.rolesToRemove);

/** The roles this thread holds that the move would end, named for people. */
const endedRolesOf = Effect.fn("BanneretThreadMove.endedRoles")(function* (
  threadId: ThreadId,
  target: {
    readonly projectId: ProjectId | null;
    readonly scratch: boolean;
    readonly workspaceId?: string;
  },
) {
  const linked = yield* LinkedMoveWorkspace;
  const all = yield* readDesignations;
  const scopes = yield* loadScopes();
  const projects = yield* (yield* ProjectService).listShells();
  const targetShell = projects.find((project) => project.id === target.projectId);
  const ended: EndedOrchestratorRole[] = [];
  for (const [key, state] of Object.entries(all)) {
    const scope = scopes.find((candidate) => candidate.key === key);
    if (
      !linked &&
      state.main === threadId &&
      (target.workspaceId === undefined
        ? !target.scratch && !(targetShell && scope?.contains(targetShell))
        : key !== target.workspaceId)
    )
      ended.push({ role: "main", workspace: scope?.name ?? key });
    for (const [projectId, holder] of Object.entries(state.projects)) {
      if (
        holder !== threadId ||
        (projectId === target.projectId &&
          (target.workspaceId === undefined || key === target.workspaceId))
      )
        continue;
      ended.push({
        role: "project",
        project: projects.find((project) => project.id === projectId)?.title ?? "its project",
      });
    }
  }
  return ended;
});

const readThread = Effect.fn("BanneretThreadMove.readThread")(function* (threadId: ThreadId) {
  const thread = yield* (yield* ThreadManagementService)
    .getThreadShell(threadId)
    .pipe(Effect.mapError(failed("Could not read the thread.")));
  if (!thread || thread.deletedAt) return yield* refuse("That thread no longer exists.");
  return thread;
});

/**
 * Whether the thread has a folder of its own that a move would leave behind: a worktree, or a No
 * project folder with files in it. A worktree an earlier move made and nothing changed does not
 * count, nor do installed packages, and a folder that is gone holds nothing. A folder that cannot be
 * read counts as holding files.
 */
const ownFolderReason = Effect.fn("BanneretThreadMove.ownFolderReason")(function* (
  thread: OrchestrationV2ThreadShell,
) {
  if (thread.worktreePath === null) return null;
  // A project's root is shared by its threads: a thread moved into No project from it keeps that root.
  const roots = (yield* (yield* ProjectService).listShells()).map(
    (project) => project.workspaceRoot,
  );
  if (roots.includes(thread.worktreePath)) return null;
  if (!(yield* isScratchThread(thread)))
    return (yield* isUntouchedMoveWorktree(thread)) ? null : "This thread works in a worktree.";
  const fs = yield* FileSystem.FileSystem;
  const folder = thread.worktreePath;
  if (!(yield* fs.exists(folder).pipe(Effect.orElseSucceed(() => true)))) return null;
  const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => [folder]));
  return names.some((name) => name !== "node_modules")
    ? "This thread has files in its folder."
    : null;
});

/** How far a move of this thread to the target got: nothing, the folder, or the project too. */
type Progress = "start" | "folder" | "project";

/**
 * Reads the state of an earlier move that stopped. The target is null for No project when it does
 * not exist yet. A thread whose folder is already the target's root, a worktree a move made for it
 * there, or a No project folder made for this thread, while its project is still the old one,
 * stopped between the folder and the project step.
 */
const progressOf = Effect.fn("BanneretThreadMove.progressOf")(function* (
  thread: OrchestrationV2ThreadShell,
  target: Target | null,
) {
  const folders = yield* ManagedProjectFolders;
  const there =
    target !== null && !target.scratch
      ? thread.projectId === target.projectId
      : yield* folders.isScratchProject(thread.projectId);
  if (there) return "project";
  const folder = thread.worktreePath;
  if (folder === null) return "start";
  if (target !== null && !target.scratch)
    return folder === target.workspaceRoot || isMoveWorktreeFor(thread, target.projectId)
      ? "folder"
      : "start";
  // A No project thread in an earlier root keeps its own folder.
  if (yield* isScratchThread(thread)) return "folder";
  const root = Option.getOrUndefined(yield* folders.scratchRoot);
  if (root === undefined) return "start";
  const path = yield* Path.Path;
  return path.dirname(path.resolve(folder)) === path.resolve(root) &&
    path.basename(folder).includes(threadFolderMark(thread.id))
    ? "folder"
    : "start";
});

/** Whether a task bound to the thread still points at another project than the thread's. */
const tasksBehind = Effect.fn("BanneretThreadMove.tasksBehind")(function* (
  thread: OrchestrationV2ThreadShell,
) {
  const { tasks } = yield* (yield* ScheduledTaskService)
    .list()
    .pipe(Effect.mapError(failed("Could not read the thread's scheduled tasks.")));
  return tasks.some((task) => task.threadId === thread.id && task.projectId !== thread.projectId);
});

const checkWorkspaceMove = Effect.fn("BanneretThreadMove.checkWorkspaceMove")(function* (
  thread: OrchestrationV2ThreadShell,
  destination: Effect.Success<ReturnType<typeof workspaceDestination>>,
) {
  yield* requireNoThreadLease(thread.id);
  const endedRoles = yield* endedRolesOf(thread.id, {
    projectId: destination.projectId,
    scratch: destination.kind === "scratch",
    workspaceId: destination.workspaceId,
  });
  const denied = (reason: string): ThreadMovePlan => ({ mode: "refused", reason, endedRoles });
  if (thread.archivedAt) return denied("Restore this thread before moving it.");
  if (destination.kind === "current" && endedRoles.length === 0 && !(yield* tasksBehind(thread)))
    return denied("This thread is already there.");
  if (destination.kind !== "current") {
    const records = yield* (yield* ThreadManagementService)
      .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
      .pipe(Effect.mapError(failed("Could not read the thread.")));
    if (threadHasUnfinishedWork(records)) return denied("Finish or stop the current turn first.");
  }
  return { mode: "move", endedRoles } satisfies ThreadMovePlan;
});

/** What a move would do, decided the way `move` decides it. */
export const plan = Effect.fn("BanneretThreadMove.plan")(function* (
  input: ThreadMoveInput,
  session?: MoveSession,
  scratchWorkspace?: string,
  /** The calling turn, planned as if it had ended: a move of its own thread waits for it. */
  ownRunId?: string,
  /** An agent asking what a move would do: a turn in progress does not refuse the answer. */
  ignoreTurns = false,
) {
  const thread = yield* readThread(input.threadId);
  if (input.destinationWorkspace) {
    return yield* workspaceDestination(thread, input, session).pipe(
      Effect.flatMap((destination) => checkWorkspaceMove(thread, destination)),
      Effect.catchTags({
        BanneretThreadMoveError: (error) =>
          error.code === "feature_unavailable"
            ? Effect.fail(error)
            : Effect.succeed({
                mode: "refused",
                reason: error.message,
                endedRoles: [],
              } as ThreadMovePlan),
      }),
    );
  }
  const access = yield* authorizeWorkspaceTransfer(thread, input, session, scratchWorkspace);
  yield* requireNoThreadLease(thread.id);
  const target = yield* resolveTarget(input.projectId, false);
  const base = { endedRoles: [] } as const;
  const refused = (reason: string): ThreadMovePlan => ({ mode: "refused", reason, ...base });
  if (thread.archivedAt) return refused("Restore this thread before moving it.");
  const progress = yield* progressOf(thread, target);
  const linked = yield* LinkedMoveWorkspace;
  const projectId = linked
    ? yield* linkedTargetProjectId(input.projectId)
    : (target?.projectId ?? null);
  const endedRoles = yield* endedRolesOf(input.threadId, {
    projectId,
    scratch: target?.scratch ?? input.projectId === null,
  });
  const roles = {
    endedRoles,
    ...(linked ? { rolePlan: yield* linkedRolePlan(thread.id, projectId) } : {}),
  };
  // In the target already: a move that stopped before its tasks or roles moved is still to finish.
  if (progress === "project")
    return endedRoles.length > 0 || (yield* tasksBehind(thread))
      ? ({ mode: "move", ...roles } as ThreadMovePlan)
      : { ...refused("This thread is already there."), ...roles };
  // A move into No project keeps the thread's folder, so only a move into a project can leave work behind.
  const intoScratch = target?.scratch ?? input.projectId === null;
  if (progress === "start" && !intoScratch && (yield* ownFolderReason(thread)) !== null)
    return { mode: "copy", ...roles } as ThreadMovePlan;
  const records = yield* (yield* ThreadManagementService)
    .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
    .pipe(Effect.mapError(failed("Could not read the thread.")));
  if (
    !ignoreTurns &&
    threadHasUnfinishedWork({
      runs: records.runs.filter((run) => run.id !== ownRunId),
      runtimeRequests: records.runtimeRequests,
    })
  )
    return {
      mode: "refused",
      reason: "Finish or stop the current turn first.",
      ...roles,
    } as ThreadMovePlan;
  // Upstream's move waits for the last turn's checkpoint. A move kept for the calling turn's end
  // waits for it there.
  if (
    !ignoreTurns &&
    ownRunId === undefined &&
    progress === "start" &&
    !intoScratch &&
    access.source.owner?.id === access.target?.id &&
    (yield* (yield* ThreadManagementService)
      .hasUnsettledCheckpointCapture(thread.id)
      .pipe(Effect.mapError(failed("Could not read the thread."))))
  )
    return {
      mode: "refused",
      reason: "This thread is still saving a checkpoint. Try again after it finishes.",
      ...roles,
    } as ThreadMovePlan;
  return { mode: "move", ...roles } as ThreadMovePlan;
});

const moveTasks = (threadId: ThreadId, projectId: ProjectId) =>
  Effect.flatMap(ScheduledTaskService, (tasks) =>
    tasks.moveThreadTasks({ threadIds: [threadId], projectId }),
  ).pipe(Effect.mapError(failed("The thread moved, but its scheduled tasks did not.")));

/**
 * The thread joins this machine's No project home and keeps the folder it works in. A thread already in
 * a No project project (home or an earlier root) stays in it. Returns the project it is in.
 */
const joinHomeScratch = Effect.fn("BanneretThreadMove.joinHomeScratch")(function* (
  thread: OrchestrationV2ThreadShell,
) {
  const folders = yield* ManagedProjectFolders;
  if (yield* folders.isScratchProject(thread.projectId)) return thread.projectId;
  const scratch = yield* isScratchThread(thread);
  // The same call a new No project thread makes: it creates this machine's one No project home if needed.
  const home = yield* folders.ensureScratchProject.pipe(Effect.option);
  if (Option.isNone(home))
    return scratch
      ? thread.projectId
      : yield* refuse("No project is not available on this machine.");
  const current = yield* (yield* ProjectService).getById(thread.projectId).pipe(Effect.option);
  const folder =
    thread.worktreePath ?? Option.getOrUndefined(Option.flatten(current))?.workspaceRoot;
  if (folder === undefined) return yield* refuse("Could not read the thread's folder.");
  const random = yield* SecureRandom.SecureRandom;
  yield* (yield* ThreadManagementService)
    .dispatch({
      type: "thread.project.adopt-folder",
      commandId: CommandId.make(`thread-workspace-move:${yield* random.uuidV4()}`),
      threadId: thread.id,
      projectId: home.value.projectId,
      folder,
    })
    .pipe(Effect.mapError(failed("Could not move the thread.")));
  return home.value.projectId;
});

const moveWorkspaceLocked = Effect.fn("BanneretThreadMove.moveWorkspace")(function* (
  input: ThreadMoveInput,
  session?: MoveSession,
) {
  const thread = yield* readThread(input.threadId);
  const target = yield* workspaceDestination(thread, input, session);
  const result = yield* checkWorkspaceMove(thread, target);
  if (result.mode === "refused") return yield* refuse(result.reason ?? "This thread cannot move.");
  if (result.endedRoles.length > 0 && (yield* VerifiedInputAuthor) !== "user")
    return yield* refuse(sensitiveApprovalRequired);
  let projectId = thread.projectId;
  if (target.kind === "scratch") {
    // The owner comes first: the home holds every workspace's No project threads, and a thread there
    // without its owner would show in Personal. A thread that is No project already (an earlier root)
    // is discoverable from the destination once the owner is set, so a failed join gives it back.
    const owners = yield* readScratchOwners;
    const previous = Object.hasOwn(owners, thread.id) ? owners[thread.id] : undefined;
    yield* moveScratchOwner(thread.id, target.workspaceId);
    projectId = yield* joinHomeScratch(thread).pipe(
      Effect.onError(() =>
        (previous === undefined
          ? clearScratchOwner(thread.id)
          : moveScratchOwner(thread.id, previous)
        ).pipe(Effect.ignore),
      ),
    );
  }
  yield* dropThreadRoles(thread.id, (workspace, role) =>
    role === "main"
      ? !target.releasesMain || workspace === target.workspaceId
      : workspace === target.workspaceId && role.project === projectId,
  ).pipe(Effect.mapError(failed("The thread moved, but its roles could not be updated.")));
  if (projectId !== thread.projectId) yield* moveTasks(thread.id, projectId);
  yield* leaveForeignGroup(thread.id);
  return { threadId: thread.id };
});

/** The orchestrator's own refusal when it gave one: upstream's service puts a general line over it. */
const refusalOf = (error: ThreadWorkspaceService.ThreadWorkspaceError) =>
  typeof (error.cause as { readonly cause?: unknown } | undefined)?.cause === "string"
    ? error.cause
    : error;

/**
 * Upstream's move to a project's root. The service the app holds is the Hub's guarded one, which
 * takes the thread lease lock this move already holds, so upstream's own is built here. The guard's
 * rules are the ones this move has checked, and upstream's RPC waits on the same lock.
 */
const moveToProjectRoot = Effect.fn("BanneretThreadMove.moveToProjectRoot")(function* (
  threadId: ThreadId,
  projectId: ProjectId,
) {
  yield* Effect.flatMap(ThreadWorkspaceService.ThreadWorkspaceService, (upstream) =>
    upstream.moveWorkspace({ threadId, target: { type: "project", projectId } }),
  ).pipe(
    Effect.provide(ThreadWorkspaceService.layer, { local: true }),
    Effect.catch((error) =>
      // Upstream moves the scheduled tasks too. When only that failed the thread is there already,
      // and the caller's own task step finishes it, or says why not.
      Effect.flatMap(readThread(threadId), (now) =>
        now.projectId === projectId
          ? Effect.void
          : Effect.fail(failed("Could not move the thread.")(refusalOf(error))),
      ),
    ),
  );
});

/**
 * The folder step, then the project step. A failed project step puts the old folder back only from
 * "start", where it is still known.
 */
const moveInSteps = Effect.fn("BanneretThreadMove.moveInSteps")(function* (
  thread: OrchestrationV2ThreadShell,
  target: Target,
  progress: Exclude<Progress, "project">,
  worktree: Effect.Success<ReturnType<typeof createMoveWorktree>>,
) {
  const threads = yield* ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const command = (label: string) =>
    random.uuidV4().pipe(Effect.map((id) => CommandId.make(`thread-move:${label}:${id}`)));
  const current = yield* (yield* ProjectService).getById(thread.projectId).pipe(Effect.option);
  const cwd =
    thread.worktreePath ??
    Option.getOrUndefined(Option.flatten(current))?.workspaceRoot ??
    undefined;
  const folder = target.scratch
    ? cwd
    : progress === "folder"
      ? (thread.worktreePath ?? undefined)
      : (worktree?.path ?? target.workspaceRoot);
  if (folder === undefined) return yield* refuse("Could not read the thread's folder.");
  const setFolder = (worktreePath: string | null, branch: string | null) =>
    command("folder").pipe(
      Effect.flatMap((commandId) =>
        threads.dispatch({
          type: "thread.metadata.update",
          commandId,
          threadId: thread.id,
          worktreePath,
          branch,
        }),
      ),
    );
  if (progress === "start" && !target.scratch)
    yield* setFolder(folder, worktree?.branch ?? null).pipe(
      Effect.tapError(() => worktree?.remove ?? Effect.void),
      Effect.mapError(failed("Could not move the thread.")),
    );
  yield* command("project").pipe(
    Effect.flatMap((commandId) =>
      threads.dispatch({
        type: "thread.project.adopt-folder",
        commandId,
        threadId: thread.id,
        projectId: target.projectId,
        // Without a folder the thread works in the project's root.
        ...(target.scratch || folder !== target.workspaceRoot ? { folder } : {}),
      }),
    ),
    Effect.catch((error) =>
      (progress === "start" && !target.scratch
        ? // The worktree goes only once the thread no longer points at it.
          setFolder(thread.worktreePath, thread.branch).pipe(
            Effect.andThen(worktree?.remove ?? Effect.void),
            Effect.ignore,
          )
        : Effect.void
      ).pipe(Effect.andThen(Effect.fail(failed("Could not move the thread.")(error)))),
    ),
  );
});

/**
 * Takes a thread from where `progress` says it is to the target: its folder and project, then its
 * scheduled tasks. Any designation clean-up is the caller's.
 */
const relocate = Effect.fn("BanneretThreadMove.relocate")(function* (
  thread: OrchestrationV2ThreadShell,
  target: Target,
  progress: Progress,
  /** A move that stays in the thread's workspace. A copy, or a move out of it, does not. */
  inWorkspace = false,
  /** Told once the thread works in a worktree this call made. */
  onNewWorktree?: (made: MovedWorktree) => void,
) {
  if (progress !== "project") {
    // On the same machine a move into No project never changes where the thread works: it keeps its
    // folder, or its old project's root. A move into a project works in the project's root, or in a
    // new worktree of it when the project asks for one.
    const worktree =
      progress === "start" && !target.scratch
        ? yield* createMoveWorktree(thread.id, target).pipe(
            Effect.mapError(failed("Could not create a worktree for the thread.")),
          )
        : null;
    // Upstream's move only goes to the project's root, and would make No project a new folder.
    if (inWorkspace && progress === "start" && !target.scratch && worktree === null)
      yield* moveToProjectRoot(thread.id, target.projectId);
    else yield* moveInSteps(thread, target, progress, worktree);
    if (worktree)
      onNewWorktree?.({
        threadId: thread.id,
        projectId: target.projectId,
        path: worktree.path,
        branch: worktree.branch,
      });
  }
  if (!target.scratch) yield* clearScratchOwner(thread.id);
  yield* moveTasks(thread.id, target.projectId);
  yield* leaveForeignGroup(thread.id);
});

/**
 * Moves a thread. The caller holds the designation lock. Ends the roles the move takes away.
 * Fails unless `plan` says `move`.
 */
const moveWithAccess = Effect.fn("BanneretThreadMove.moveLocked")(function* (
  input: ThreadMoveInput,
  workspaceId?: string,
  session?: MoveSession,
  onNewWorktree?: (made: MovedWorktree) => void,
) {
  if (input.destinationWorkspace) return yield* moveWorkspaceLocked(input, session);
  const linked = yield* LinkedMoveWorkspace;
  const result = yield* plan(input, session, workspaceId);
  if (linked && linked.rolePlan === undefined) return yield* refuse(sensitiveApprovalRequired);
  if (
    linked?.rolePlan !== undefined &&
    result.rolePlan !== undefined &&
    !sameRolePlan(linked.rolePlan, result.rolePlan)
  )
    return yield* refuse(linkedMoveRolesChanged);
  if (result.mode === "copy")
    return yield* refuse(
      "This thread has work in its own folder. Copy it into the project instead.",
    );
  if (result.mode === "refused") return yield* refuse(result.reason ?? "This thread cannot move.");
  if (
    !linked &&
    result.endedRoles.length > 0 &&
    (yield* toolAsksFirst({ tool: "banneret_thread_move" }, { threadId: input.threadId })) &&
    (yield* VerifiedInputAuthor) !== "user"
  ) {
    const approval = yield* SensitiveCallApproval;
    if (
      approval?.name !== "banneret_thread_move" ||
      approval.args.projectId !== input.projectId ||
      (approval.args.threadId !== undefined && approval.args.threadId !== input.threadId)
    )
      return yield* refuse(sensitiveApprovalRequired);
  }
  const thread = yield* readThread(input.threadId);
  const access = linked
    ? undefined
    : yield* authorizeWorkspaceTransfer(thread, input, session, workspaceId);
  const target = yield* resolveTarget(input.projectId, true);
  if (target === null) return yield* refuse("That project no longer exists.");
  const fromScratch = yield* (yield* ManagedProjectFolders).isScratchProject(thread.projectId);
  const progress = yield* progressOf(thread, target);
  if (linked) {
    const current = yield* readThread(input.threadId);
    if (current.projectId !== thread.projectId || current.archivedAt)
      return yield* refuse("The thread changed while this move was planned.");
    yield* authorizeWorkspaceTransfer(current, input, session, workspaceId);
    if (
      !linked.rolePlan ||
      !sameRolePlan(linked.rolePlan, yield* linkedRolePlan(current.id, target.projectId))
    )
      return yield* refuse(linkedMoveRolesChanged);
  }
  const approvedRemovals = linked?.rolePlan?.rolesToRemove;
  const commit = Effect.gen(function* () {
    if (target.scratch && !fromScratch) {
      yield* moveScratchOwner(thread.id, access?.target?.id ?? linked?.workspaceId ?? "personal");
    }
    // A linked machine's move has no `access`: its check refuses any other workspace.
    const inWorkspace = access === undefined || access.source.owner?.id === access.target?.id;
    yield* relocate(thread, target, progress, inWorkspace, onNewWorktree);
    // Leaving No project leaves the thread's own folder behind; it goes if nothing of the person's is in it.
    if (fromScratch && !target.scratch) yield* cleanUpThreadScratchFolder(thread);
    yield* dropThreadRoles(thread.id, (workspace, role) => {
      if (role === "main")
        return !access?.releasesMain || (access.target?.id ?? "personal") === workspace;
      if (!linked) return role.project === target.projectId;
      return !approvedRemovals?.some(
        (slot) => slot.workspaceId === workspace && slot.projectId === role.project,
      );
    }).pipe(Effect.mapError(failed("The thread moved, but its roles could not be updated.")));
  });
  yield* linked && approvedRemovals?.length ? linked.whileConfirmed(commit) : commit;
  return { threadId: thread.id };
});

export const moveLocked = (...args: Parameters<typeof moveWithAccess>) => {
  const verified = args[2]?.verifiedPerson;
  const move = moveWithAccess(...args);
  return withThreadLeaseLock(
    verified === undefined
      ? move
      : verified.pipe(
          Effect.flatMap((person) =>
            move.pipe(Effect.provideService(VerifiedInputAuthor, inputAuthor(person))),
          ),
        ),
  );
};

// A second request waiting on the designation lock would otherwise re-plan from
// the first move's destination and silently move the same thread a second time.
const movingThreads = new Set<ThreadId>();

export const move = (
  input: ThreadMoveInput,
  session?: MoveSession,
  onNewWorktree?: (made: MovedWorktree) => void,
) =>
  Effect.acquireUseRelease(
    Effect.suspend(() => {
      if (movingThreads.has(input.threadId))
        return Effect.fail(
          refuse("This thread is already moving. Wait for it to finish, then try again."),
        );
      movingThreads.add(input.threadId);
      return Effect.succeed(input.threadId);
    }),
    () => designationLock.withPermits(1)(moveLocked(input, undefined, session, onNewWorktree)),
    (threadId) => Effect.sync(() => movingThreads.delete(threadId)),
  );

/**
 * The app's Move to…: the one move that runs a new worktree's setup script, and only when a person
 * asks. It starts after the move lets go of its locks, since its terminal takes one of its own.
 */
const moveFromApp = Effect.fnUntraced(function* (input: ThreadMoveInput, session: MoveSession) {
  const person = yield* session.verifiedPerson ?? Effect.succeed(false);
  let made: MovedWorktree | undefined;
  return yield* move(
    input,
    session,
    person
      ? (worktree) => {
          made = worktree;
        }
      : undefined,
  ).pipe(
    // Also when a later step fails: the thread works in the worktree by then.
    Effect.ensuring(Effect.suspend(() => (made ? startMoveSetupScript(made) : Effect.void))),
  );
});

const ungroup = Effect.fn("BanneretThreadMove.ungroup")(function* (threadId: ThreadId) {
  if (!(yield* readThread(threadId)).group) return;
  const random = yield* SecureRandom.SecureRandom;
  yield* (yield* ThreadManagementService)
    .dispatch({
      type: "thread.group.set",
      commandId: CommandId.make(`thread-copy-ungroup:${yield* random.uuidV4()}`),
      threadId,
      group: null,
    })
    .pipe(Effect.ignoreCause({ log: true }));
});

const deleteCopy = Effect.fn("BanneretThreadMove.deleteCopy")(function* (threadId: ThreadId) {
  const random = yield* SecureRandom.SecureRandom;
  yield* (yield* ThreadManagementService).dispatch({
    type: "thread.delete",
    commandId: CommandId.make(`thread-copy-undo:${yield* random.uuidV4()}`),
    threadId,
  });
});

/**
 * A new thread in the project, started with the portable hand-off of this thread's context. The
 * original stays as it is and shows a line that links to the copy.
 */
export const copy = Effect.fn("BanneretThreadMove.copy")(function* (
  input: ThreadMoveInput,
  /** Who asked: the thread's person in the app, or an agent through its tool. */
  asker: "person" | "agent" = "person",
  session?: MoveSession,
) {
  if (input.destinationWorkspace) return yield* refuse("Choose a project to copy into.");
  const thread = yield* readThread(input.threadId);
  const linked = yield* LinkedMoveWorkspace;
  const access = linked
    ? undefined
    : yield* authorizeWorkspaceTransfer(thread, input, session, undefined, "copy");
  if (thread.archivedAt) return yield* refuse("Restore this thread before copying it.");
  const target = yield* resolveTarget(input.projectId, true);
  if (target === null) return yield* refuse("That project no longer exists.");
  if (thread.projectId === target.projectId) return yield* refuse("This thread is already there.");
  const random = yield* SecureRandom.SecureRandom;
  const commandId = CommandId.make(`thread-copy:${yield* random.uuidV4()}`);
  const copyId = ThreadId.make(`${commandId}:copy`);
  if (linked) {
    const current = yield* readThread(input.threadId);
    if (current.projectId !== thread.projectId || current.archivedAt)
      return yield* refuse("The thread changed while this copy was planned.");
    yield* authorizeWorkspaceTransfer(current, input, session, undefined, "copy");
  }
  const owner = target.scratch ? (access?.target?.id ?? linked?.workspaceId) : undefined;
  yield* (yield* ThreadManagementService)
    .dispatch({
      type: "thread.fork",
      commandId,
      sourceThreadId: thread.id,
      targetThreadId: copyId,
      sourcePoint: { type: "latest_stable" },
      title: thread.title,
      createdBy: asker === "agent" ? "agent" : "user",
      creationSource: asker === "agent" ? "mcp" : "web",
    })
    .pipe(
      withScratchWorkspace(target.scratch ? (owner ?? "personal") : null),
      Effect.mapError((error) =>
        isDispatchError(error) &&
        error.commandType === "thread.fork" &&
        error.cause === "No stable source run was found for fork source latest_stable."
          ? refuse(
              "This thread has no completed turn saved for copying. Send a message here, wait for the reply to finish, then try Copy here again.",
            )
          : failed("Could not copy the thread.")(error),
      ),
    );
  const created = yield* readThread(copyId);
  yield* relocate(created, target, "start").pipe(
    // A copy that stays in the old project would be a stray duplicate, so remove it.
    Effect.tapError(() => deleteCopy(copyId).pipe(Effect.ignore)),
  );
  // The fork put the original in a new group with the copy. A copy that left takes that with it.
  if (!thread.group && !(yield* readThread(copyId)).group) yield* ungroup(thread.id);
  return { threadId: copyId };
});

const isMoveError = Schema.is(BanneretThreadMoveError);
/** Whatever went wrong below, a person sees one error with its reason. */
const asMoveError = (error: unknown) => (isMoveError(error) ? error : refuse(reasonOf(error)));

export const rpcHandlers = (session: MoveSession) => ({
  [BANNERET_THREAD_MOVE_WS_METHODS.plan]: (input: ThreadMoveInput) =>
    plan(input, session).pipe(Effect.mapError(asMoveError)),
  [BANNERET_THREAD_MOVE_WS_METHODS.move]: (input: ThreadMoveInput) =>
    moveFromApp(input, session).pipe(Effect.mapError(asMoveError)),
  [BANNERET_THREAD_MOVE_WS_METHODS.copy]: (input: ThreadMoveInput) =>
    (session.verifiedPerson ?? Effect.succeed(false)).pipe(
      Effect.flatMap((person) => copy(input, person ? "person" : "agent", session)),
      Effect.mapError(asMoveError),
    ),
});

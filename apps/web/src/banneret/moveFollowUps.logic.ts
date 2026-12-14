// Banneret Hub: what a move to another machine leaves to follow up. T3 hides the old copy and switches
// a task that sends to it off the next time it runs; these find those tasks and make them again.
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { CommandId } from "@t3tools/contracts";
import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

type Shell = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title" | "handoff">;

/** A thread that moved away, and where it continues. */
export interface MovedThread {
  readonly handoffId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly to: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly label: string;
  };
}

export const movedThread = (shell: Shell): MovedThread | null =>
  shell.handoff?.state === "departed"
    ? {
        handoffId: shell.handoff.handoffId,
        environmentId: shell.environmentId,
        threadId: shell.id,
        title: shell.title,
        to: {
          environmentId: shell.handoff.environmentId,
          threadId: shell.handoff.threadId,
          label: shell.handoff.label,
        },
      }
    : null;

/**
 * The tasks that still send to a thread. A webhook task is left to its settings page: making it again
 * would give it another address and lose its secret.
 */
export const tasksLeftBehind = (
  tasks: ReadonlyArray<ScheduledTask>,
  thread: ThreadId | ReadonlySet<ThreadId>,
) =>
  tasks.filter(
    (task) =>
      task.schedule.type !== "webhook" &&
      task.threadId != null &&
      (typeof thread === "string" ? task.threadId === thread : thread.has(task.threadId)),
  );

/** A schedule belongs to the original machine even if another machine has the same thread id. */
export function movedScheduleCount(
  moved: readonly MovedThread[],
  environmentId: EnvironmentId,
  tasks: readonly ScheduledTask[],
) {
  const ids = new Set(
    moved
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => thread.threadId),
  );
  return tasksLeftBehind(tasks, ids).length;
}

// Keep the same bounded command id after a reload or a lost reply.
function copyCommand(handoffId: string, threadId: ThreadId, taskId: string) {
  const key = JSON.stringify([handoffId, threadId, taskId]);
  return CommandId.make("move-task-" + bytesToHex(sha256(new TextEncoder().encode(key))));
}

/** Match the server's scheduledTaskIdForCommand only in the arrival thread and its project. */
export function existingScheduleCopy(
  tasks: readonly ScheduledTask[],
  destination: { handoffId: string; threadId: ThreadId; projectId: ProjectId },
  taskId: string,
) {
  const id = `scheduled-task:${copyCommand(destination.handoffId, destination.threadId, taskId)}`;
  return tasks.find(
    (task) =>
      task.id === id &&
      task.threadId === destination.threadId &&
      task.projectId === destination.projectId,
  );
}

/** The same task, sending to the thread where it continues. Never turn a gated task into an unconditional one. */
export function recreatedTask(
  task: ScheduledTask,
  destination: {
    readonly handoffId: string;
    readonly supportsGateScripts?: boolean;
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  },
  now = Date.now(),
): ScheduledTaskUpsertInput | null {
  if (task.schedule.type === "webhook" || (task.gateScript && !destination.supportsGateScripts))
    return null;
  return {
    commandId: copyCommand(destination.handoffId, destination.threadId, task.id),
    title: task.title,
    prompt: task.prompt,
    // A script written for the old folder needs review in its new location.
    enabled:
      !task.gateScript && (task.schedule.type !== "once" || Date.parse(task.schedule.runAt) > now),
    ...(task.gateScript ? { gateScript: task.gateScript } : {}),
    schedule: task.schedule,
    projectId: destination.projectId,
    threadId: destination.threadId,
    ...(task.threadMode === undefined ? {} : { threadMode: task.threadMode }),
    // A worktree or folder named on the old machine is not there; the task sends to its thread.
    workspaceStrategy: { type: "root" },
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
  };
}

/**
 * The threads that finished moving while the app watched: seen moving before, moved now. A thread
 * already moved when the app first sees it is old news.
 */
export function newlyMoved(seen: Map<string, string | null>, shells: ReadonlyArray<Shell>) {
  const arrived: MovedThread[] = [];
  for (const shell of shells) {
    const key = `${shell.environmentId}\u0000${shell.id}`;
    const state = shell.handoff?.state ?? null;
    const before = seen.get(key);
    seen.set(key, state);
    const moved = movedThread(shell);
    if (moved && (before === "pending" || before === "departing")) arrived.push(moved);
  }
  return arrived;
}

// Banneret Hub: what a move to another machine leaves to follow up. T3 hides the old copy and switches
// a task that sends to it off the next time it runs; these find those tasks and make them again.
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
export const tasksLeftBehind = (tasks: ReadonlyArray<ScheduledTask>, thread: ThreadId) =>
  tasks.filter((task) => task.threadId === thread && task.schedule.type !== "webhook");

/** The same task, sending to the thread where it continues. Null for a webhook task. */
export function recreatedTask(
  task: ScheduledTask,
  destination: { readonly projectId: ProjectId; readonly threadId: ThreadId },
): ScheduledTaskUpsertInput | null {
  if (task.schedule.type === "webhook") return null;
  return {
    title: task.title,
    prompt: task.prompt,
    enabled: true,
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

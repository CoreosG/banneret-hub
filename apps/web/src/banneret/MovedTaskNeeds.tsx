// Banneret Hub: Needs you lists the scheduled tasks that still send to a thread which moved to another
// machine. Each is made again where the thread went, or deleted, one at a time.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScheduledTask } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { scheduleLabel } from "../components/settings/scheduledTasksSettings.logic";
import { toastManager } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import { readThreadShell, useThreadShell, useThreadShells } from "../state/entities";
import { useEnvironment, useEnvironmentIdentities } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { InboxCheck } from "./ui/InboxCheck";
import { useWorkspaceScopedThreads } from "./useWorkspaceScopedThreads";
import { PausedAfterMove } from "./MoveFollowUps";
import {
  existingScheduleCopy,
  movedScheduleCount,
  movedThread,
  recreatedTask,
  tasksLeftBehind,
  type MovedThread,
} from "./moveFollowUps.logic";

function useMovedThreads() {
  const moved = useWorkspaceScopedThreads(useThreadShells()).flatMap(
    (shell) => movedThread(shell) ?? [],
  );
  const machines = [...new Set(moved.map((thread) => thread.environmentId))];
  return { moved, machines };
}

const schedules = environmentAtomList("moved-thread-schedules", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

export function useMovedTaskSummary(enabled: boolean) {
  const { moved, machines } = useMovedThreads();
  const results = useAtomValue(schedules(environmentIdsKey(enabled ? machines : [])));
  const count = results.reduce((count, result, index) => {
    const tasks = AsyncResult.getOrElse(result, () => null)?.tasks ?? [];
    const machine = machines[index];
    return machine ? count + movedScheduleCount(moved, machine, tasks) : count;
  }, 0);
  return {
    count,
    failed: results.some(
      (result) => !result.waiting && AsyncResult.getOrElse(result, () => null) === null,
    ),
    checking: results.some(
      (result) => result.waiting && AsyncResult.getOrElse(result, () => null) === null,
    ),
  };
}

export function MovedTaskNeeds() {
  const { moved, machines } = useMovedThreads();
  return machines.map((environmentId) => (
    <MachineTasks
      key={environmentId}
      environmentId={environmentId}
      moved={moved.filter((thread) => thread.environmentId === environmentId)}
    />
  ));
}

function MachineTasks({
  environmentId,
  moved,
}: {
  readonly environmentId: EnvironmentId;
  readonly moved: ReadonlyArray<MovedThread>;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const identities = useEnvironmentIdentities();
  if (query.data === null) {
    const label = identities.find((entry) => entry.environmentId === environmentId)?.label;
    return (
      <InboxCheck
        subject="schedules"
        machine={label ?? "the previous machine"}
        retry={query.error && !query.isPending ? query.refresh : undefined}
      />
    );
  }
  return moved.map((thread) => {
    const tasks = tasksLeftBehind(query.data?.tasks ?? [], thread.threadId);
    return tasks.length === 0 ? null : (
      <ThreadTasks
        key={thread.handoffId}
        thread={thread}
        tasks={tasks}
        timeZone={query.data?.timeZone}
      />
    );
  });
}

function ThreadTasks({
  thread,
  tasks,
  timeZone,
}: {
  readonly thread: MovedThread;
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly timeZone: string | undefined;
}) {
  const navigate = useNavigate();
  const source = useEnvironmentIdentities().find(
    (entry) => entry.environmentId === thread.environmentId,
  );
  const destination = useEnvironment(thread.to.environmentId);
  const arrival = useThreadShell(scopeThreadRef(thread.to.environmentId, thread.to.threadId));
  const copies = useEnvironmentQuery(
    destination?.connection.phase === "connected" && arrival?.projectId != null
      ? serverEnvironment.scheduledTasksLive({ environmentId: thread.to.environmentId, input: {} })
      : null,
  );
  const review = (task: ScheduledTask) =>
    void navigate({
      to: "/settings/scheduled-tasks",
      search: { environmentId: thread.to.environmentId, taskId: task.id },
    });
  const supportsGateScripts =
    destination?.serverConfig?.environment.capabilities.scheduledTaskGateScripts === true;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const create = useAtomCommand(serverEnvironment.upsertScheduledTask, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, { reportFailure: false });
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [createdThere, setCreatedThere] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (set: typeof setFailed, id: string, on: boolean) =>
    set((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const deleteHere = async (task: ScheduledTask) => {
    const result = await remove({ environmentId: thread.environmentId, input: { id: task.id } });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return true;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: `Could not delete “${task.title}”`,
      ...(error instanceof Error ? { description: error.message } : {}),
    });
    return false;
  };

  const recreate = async (task: ScheduledTask) => {
    // The thread's project there is known only while the app is connected to that machine.
    const there = readThreadShell({
      environmentId: thread.to.environmentId,
      threadId: thread.to.threadId,
    });
    const input =
      there?.projectId == null
        ? null
        : recreatedTask(task, {
            handoffId: thread.handoffId,
            supportsGateScripts,
            projectId: there.projectId,
            threadId: thread.to.threadId,
          });
    const created = input ? await create({ environmentId: thread.to.environmentId, input }) : null;
    if (
      created?._tag !== "Success" ||
      (input?.enabled === false && created.value.task.enabled) ||
      (task.gateScript && created.value.task.gateScript !== task.gateScript)
    ) {
      mark(setFailed, task.id, true);
      return;
    }
    // Made there: the one here goes, so it is not made twice.
    if (input?.enabled === false) {
      const saved = created.value.task;
      toastManager.add({
        type: "success",
        title: `“${task.title}” is paused on ${thread.to.label}`,
        description: task.gateScript
          ? "Review the gate script and schedule before enabling it."
          : "Pick a future time before enabling it.",
        actionProps: {
          children: "Edit schedule",
          onClick: () => review(saved),
        },
      });
    }
    mark(setCreatedThere, task.id, true);
    await deleteHere(task);
  };

  const once = async (id: string, run: (task: ScheduledTask) => Promise<unknown>) => {
    const task = tasks.find((candidate) => candidate.id === id);
    if (!task || busy.has(id)) return;
    mark(setBusy, id, true);
    mark(setFailed, id, false);
    await run(task);
    mark(setBusy, id, false);
  };

  return (
    <PausedAfterMove
      source={source?.label}
      thread={thread.title}
      machine={thread.to.label}
      tasks={tasks.map((task) => {
        const copy =
          copies.data && arrival?.projectId != null
            ? existingScheduleCopy(
                copies.data.tasks,
                {
                  handoffId: thread.handoffId,
                  threadId: thread.to.threadId,
                  projectId: arrival.projectId,
                },
                task.id,
              )
            : undefined;
        return {
          ...(copy ? { copy: { enabled: copy.enabled, review: () => review(copy) } } : {}),
          id: task.id,
          name: task.title,
          schedule: scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt),
          runAt: task.schedule.type === "once" ? task.schedule.runAt : undefined,
          failed: failed.has(task.id),
          gate: task.gateScript ? (supportsGateScripts ? "review" : "unavailable") : undefined,
          createdThere: createdThere.has(task.id),
          busy: busy.has(task.id),
        };
      })}
      onRecreate={(id) => void once(id, recreate)}
      onDelete={(id) => void once(id, deleteHere)}
    />
  );
}

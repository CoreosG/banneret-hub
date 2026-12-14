import { EnvironmentId, ProjectId, ThreadId, type ScheduledTask } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  existingScheduleCopy,
  movedScheduleCount,
  movedThread,
  newlyMoved,
  recreatedTask,
  tasksLeftBehind,
} from "./moveFollowUps.logic";

const here = EnvironmentId.make("here");
const laptop = EnvironmentId.make("laptop");
const old = ThreadId.make("old");
const moved = ThreadId.make("moved");
const shell = (state: "departing" | "departed" | null) => ({
  environmentId: here,
  id: old,
  title: "My orchestrator",
  handoff:
    state === null
      ? null
      : {
          state,
          handoffId: "handoff",
          environmentId: laptop,
          label: "Laptop",
          ...(state === "departed" ? { threadId: moved } : {}),
        },
});
const task = (id: string, threadId: ThreadId | null, type: "interval" | "webhook" = "interval") =>
  ({
    id,
    title: id,
    prompt: "Summarise",
    enabled: false,
    schedule: type === "interval" ? { type, everyMs: 60_000 } : { type, signature: null },
    projectId: ProjectId.make("source-project"),
    threadId,
    workspaceStrategy: { type: "existing_worktree", worktreePath: "/only/there" },
    modelSelection: { instanceId: "codex", model: "gpt" },
    runtimeMode: "full-access",
    interactionMode: "default",
  }) as unknown as ScheduledTask;

describe("movedThread", () => {
  it("is only a thread whose move finished", () => {
    expect(movedThread(shell("departed") as never)?.to).toEqual({
      environmentId: laptop,
      threadId: moved,
      label: "Laptop",
    });
    expect(movedThread(shell("departing") as never)).toBeNull();
    expect(movedThread(shell(null) as never)).toBeNull();
  });
});

describe("newlyMoved", () => {
  it("reports a move the app watched, once", () => {
    const seen = new Map<string, string | null>();
    expect(newlyMoved(seen, [shell("departing") as never])).toEqual([]);
    expect(newlyMoved(seen, [shell("departed") as never]).map((one) => one.threadId)).toEqual([
      old,
    ]);
    expect(newlyMoved(seen, [shell("departed") as never])).toEqual([]);
  });

  it("says nothing about a thread that had already moved when first seen", () => {
    expect(newlyMoved(new Map(), [shell("departed") as never])).toEqual([]);
  });
});

describe("tasks left behind", () => {
  it("are those that send to the thread, without webhooks", () => {
    const tasks = [task("a", old), task("b", moved), task("c", null), task("d", old, "webhook")];
    expect(tasksLeftBehind(tasks, old).map((one) => one.id)).toEqual(["a"]);
  });

  it("counts only the original machine's actionable schedules until removed", () => {
    const thread = movedThread(shell("departed") as never)!;
    const tasks = [task("a", old), task("b", moved), task("c", null), task("d", old, "webhook")];
    expect(movedScheduleCount([thread], laptop, tasks)).toBe(0);
    expect(movedScheduleCount([], here, tasks)).toBe(0);
    expect(movedScheduleCount([thread], here, tasks)).toBe(1);
    expect(movedScheduleCount([thread], here, tasks.slice(1))).toBe(0);
  });

  it("preserves a gate only on a supporting destination and waits for review", () => {
    const source = { ...task("daily", old), gateScript: "test -f ready" };
    const destination = {
      handoffId: "transfer",
      projectId: ProjectId.make("there"),
      threadId: moved,
    };
    expect(recreatedTask(source, destination)).toBeNull();
    expect(recreatedTask(source, { ...destination, supportsGateScripts: false })).toBeNull();
    expect(recreatedTask(source, { ...destination, supportsGateScripts: true })).toMatchObject({
      gateScript: source.gateScript,
      enabled: false,
      threadId: moved,
    });
  });

  it("copies a one-time task paused once its time has passed, keeping its prompt and retry identity", () => {
    const destination = {
      handoffId: "transfer",
      projectId: ProjectId.make("there"),
      threadId: moved,
    };
    const runAt = "2026-10-01T09:00:00.000Z";
    const source: ScheduledTask = { ...task("once", old), schedule: { type: "once", runAt } };
    const before = recreatedTask(source, destination, Date.parse(runAt) - 1);
    expect(before?.enabled).toBe(true);
    for (const now of [Date.parse(runAt), Date.parse(runAt) + 1000]) {
      expect(recreatedTask(source, destination, now)).toMatchObject({
        enabled: false,
        schedule: source.schedule,
        prompt: source.prompt,
        threadId: moved,
        commandId: before?.commandId,
      });
    }
  });

  it("finds an edited copy after reload only for its move, thread and project", () => {
    const destination = {
      handoffId: "transfer",
      projectId: ProjectId.make("there"),
      threadId: moved,
    };
    const command = recreatedTask(task("a", old), destination)?.commandId;
    const saved = {
      ...task(`scheduled-task:${command}`, moved),
      projectId: destination.projectId,
      title: "Edited",
    };
    expect(existingScheduleCopy([saved], destination, "a")).toBe(saved);
    expect(existingScheduleCopy([saved], destination, "b")).toBeUndefined();
    expect(
      existingScheduleCopy([saved], { ...destination, handoffId: "other" }, "a"),
    ).toBeUndefined();
    expect(existingScheduleCopy([{ ...saved, threadId: old }], destination, "a")).toBeUndefined();
    expect(
      existingScheduleCopy([{ ...saved, projectId: ProjectId.make("other") }], destination, "a"),
    ).toBeUndefined();
  });

  it("are made again switched on, sending to the thread where it continues", () => {
    const destination = {
      handoffId: "transfer",
      projectId: ProjectId.make("there"),
      threadId: moved,
    };
    expect(recreatedTask(task("a", old), destination)).toMatchObject({
      title: "a",
      enabled: true,
      projectId: "there",
      threadId: moved,
      // The old machine's folder means nothing on the new one.
      workspaceStrategy: { type: "root" },
      schedule: { type: "interval", everyMs: 60_000 },
    });
    const first = recreatedTask(task("a", old), destination);
    expect(first).not.toHaveProperty("id");
    expect(first?.commandId).toBeTruthy();
    expect(recreatedTask(task("a", old), destination)?.commandId).toBe(first?.commandId);
    expect(recreatedTask(task("b", old), destination)?.commandId).not.toBe(first?.commandId);
    expect(
      recreatedTask(task("a", old), { ...destination, handoffId: "another" })?.commandId,
    ).not.toBe(first?.commandId);
    expect(recreatedTask(task("d", old, "webhook"), destination)).toBeNull();
  });
});

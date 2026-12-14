import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import { moveThread, planThreadMove } from "./threadMoveStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn(), close: vi.fn() } }));

const ref = { environmentId: "local" as EnvironmentId, threadId: "t1" as ThreadId };
const target = { projectId: "p1" as ProjectId, label: "Personal · My app" };
const answer = (value: unknown) =>
  vi.mocked(runAtomCommand).mockResolvedValueOnce(AsyncResult.success(value) as never);
const toast = (index = 0) => vi.mocked(toastManager.add).mock.calls[index]?.[0];

beforeEach(() => {
  vi.mocked(runAtomCommand).mockReset();
  vi.mocked(toastManager.add).mockReset();
  vi.mocked(toastManager.close).mockReset();
});

it("moves at once and offers Undo, which moves the thread back the same way", async () => {
  answer({ mode: "move", endedRoles: [] });
  answer({ threadId: "t1" });
  await moveThread(ref, target, {
    undo: { projectId: "p0" as ProjectId, label: "Personal · Old" },
  });
  expect(vi.mocked(runAtomCommand).mock.calls[1]?.[2]).toMatchObject({
    input: { threadId: "t1", projectId: "p1" },
  });
  expect(toast()).toMatchObject({ title: "Moved to Personal · My app" });
  expect(toast()?.actionProps?.children).toBe("Undo");

  answer({ mode: "move", endedRoles: [] });
  answer({ threadId: "t1" });
  const undo = (toast()!.actionProps as { onClick: () => void }).onClick;
  // Repeat clicks during the exit animation must not start another request.
  answer({ mode: "refused", reason: "Repeated", endedRoles: [] });
  undo();
  undo();
  expect(toastManager.close).toHaveBeenCalledWith(toast()?.id);
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(toast(1)).toMatchObject({ title: "Moved to Personal · Old" }));
  expect(vi.mocked(runAtomCommand).mock.calls[3]?.[2]).toMatchObject({
    input: { threadId: "t1", projectId: "p0" },
  });
  expect(toast(1)?.actionProps).toBeUndefined();
  undo();
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(4);
});

it("Undo never copies: a thread with its own folder is told to move it by hand", async () => {
  answer({ mode: "move", endedRoles: [] });
  answer({ threadId: "t1" });
  await moveThread(ref, target, {
    undo: { projectId: "p0" as ProjectId, label: "Personal · Old" },
  });
  answer({ mode: "copy", endedRoles: [] });
  (toast()!.actionProps as { onClick: () => void }).onClick();
  await vi.waitFor(() => expect(toast(1)).toMatchObject({ type: "error" }));
  expect(toast(1)).toMatchObject({ title: "Could not undo the move" });
  expect(toast()?.id).toBeTruthy();
  expect(toastManager.close).toHaveBeenCalledWith(toast()?.id);
  // The move and its plan, then the undo's plan: no copy command ran.
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(3);
});

it("uses a plan the picker already has instead of asking again", async () => {
  answer({ threadId: "t1" });
  await moveThread(ref, target, { plan: { mode: "move", endedRoles: [] } });
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(1);
});

it("tells the person why a thread cannot move", async () => {
  answer({ mode: "refused", reason: "Finish or stop the current turn first.", endedRoles: [] });
  await moveThread(ref, target);
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(1);
  expect(toast()).toMatchObject({
    type: "error",
    description: "Finish or stop the current turn first.",
  });
});

it("copies a thread with a folder of its own, and opens the copy from the toast", async () => {
  answer({ mode: "copy", endedRoles: [] });
  answer({ threadId: "t2" });
  await moveThread(ref, target, { undo: { projectId: null, label: "Personal · No project" } });
  expect(toast()).toMatchObject({ title: "Copied into Personal · My app" });
  expect(toast()?.actionProps?.children).toBe("Open the copy");
});

it("shows the server's reason when the move fails", async () => {
  answer({ mode: "move", endedRoles: [] });
  vi.mocked(runAtomCommand).mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error("The project is busy."))) as never,
  );
  await moveThread(ref, target);
  expect(toast()).toMatchObject({
    title: "Could not move the thread",
    description: "The project is busy.",
  });
});

it("uses the same explicit workspace on the plan and the move request", async () => {
  const destinationWorkspace = { environmentId: ref.environmentId, workspaceId: "studio" };
  answer({ mode: "move", endedRoles: [] });
  answer({ threadId: ref.threadId });
  // No workspace reload data is needed for this fixture.
  vi.mocked(runAtomCommand).mockResolvedValueOnce(AsyncResult.success({ workspaces: [] }) as never);
  await moveThread(ref, { projectId: null, destinationWorkspace, label: "Studio · No project" });
  expect(
    vi
      .mocked(runAtomCommand)
      .mock.calls.slice(0, 2)
      .map((call) => call[2]),
  ).toEqual(
    [0, 1].map(() => ({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, projectId: null, destinationWorkspace },
    })),
  );
});

it("a quiet plan turns a failure into a refusal with its reason, and raises no toast", async () => {
  vi.mocked(runAtomCommand).mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error("Moving threads is off here."))) as never,
  );
  await expect(
    planThreadMove(ref.environmentId, ref.threadId, null, undefined, true),
  ).resolves.toEqual({
    mode: "refused",
    reason: "Moving threads is off here.",
    endedRoles: [],
  });
  expect(toastManager.add).not.toHaveBeenCalled();
});

it.each(["move", "copy"] as const)(
  "only shows progress during a slow %s and clears it on settlement",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const pending = Promise.withResolvers<unknown>();
      vi.mocked(runAtomCommand).mockReturnValueOnce(pending.promise as never);
      vi.mocked(toastManager.add).mockReturnValueOnce("active-" + mode);
      const done = moveThread(ref, target, { plan: { mode, endedRoles: [] } });
      await vi.advanceTimersByTimeAsync(200);
      expect(toastManager.add).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(800);
      expect(toast()).toMatchObject({
        type: "loading",
        timeout: 0,
        title: mode === "move" ? "Moving to Personal · My app…" : "Copying into Personal · My app…",
      });
      pending.resolve(
        mode === "move"
          ? AsyncResult.success({ threadId: "t1" })
          : AsyncResult.failure(Cause.fail(new Error("Busy"))),
      );
      await done;
      expect(toastManager.close).toHaveBeenCalledWith("active-" + mode);
      expect(toast(1)?.type).toBe(mode === "move" ? "success" : "error");
    } finally {
      vi.useRealTimers();
    }
  },
);

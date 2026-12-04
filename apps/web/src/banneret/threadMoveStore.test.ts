import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import { startThreadMove, useQuestion } from "./threadMoveStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../state/entities", () => ({ readThreadShell: () => ({ title: "Guild invites" }) }));

const ref = { environmentId: "local" as EnvironmentId, threadId: "t1" as ThreadId };
const target = { projectId: "p1" as ProjectId, label: "My app" };
const answer = (value: unknown) =>
  vi.mocked(runAtomCommand).mockResolvedValueOnce(AsyncResult.success(value) as never);

beforeEach(() => {
  vi.mocked(runAtomCommand).mockReset();
  vi.mocked(toastManager.add).mockReset();
  useQuestion.setState({ question: null, busy: false });
});

it("asks before a move, and moves only when the person confirms", async () => {
  answer({ mode: "move", endedRoles: [{ role: "main", workspace: "Company" }] });
  await startThreadMove(ref, target);
  const { question } = useQuestion.getState();
  expect(question?.title).toBe('Move "Guild invites" to My app?');
  expect(question?.lines).toContain("This thread stops being your main orchestrator for Company.");
  expect(vi.mocked(runAtomCommand)).toHaveBeenCalledTimes(1);

  answer({ threadId: "t1" });
  await question?.buttons[0]?.run();
  expect(vi.mocked(runAtomCommand).mock.calls[1]?.[2]).toMatchObject({
    input: { threadId: "t1", projectId: "p1" },
  });
  expect(toastManager.add).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Moved to My app" }),
  );
});

it("tells the person why a thread cannot move, and asks nothing", async () => {
  answer({ mode: "refused", reason: "Finish or stop the current turn first.", endedRoles: [] });
  await startThreadMove(ref, target);
  expect(useQuestion.getState().question).toBeNull();
  expect(toastManager.add).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      description: "Finish or stop the current turn first.",
    }),
  );
});

it("offers a copy for a thread with a folder of its own, and opens the copy from the toast", async () => {
  answer({ mode: "copy", endedRoles: [] });
  await startThreadMove(ref, target);
  const { question } = useQuestion.getState();
  expect(question?.title).toBe('Copy "Guild invites" into My app?');
  expect(question?.buttons[0]?.label).toBe("Copy into project");
  answer({ threadId: "t2" });
  await question?.buttons[0]?.run();
  const toast = vi.mocked(toastManager.add).mock.calls[0]?.[0];
  expect(toast).toMatchObject({ title: "Copied into My app" });
  expect(toast?.actionProps?.children).toBe("Open the copy");
});

it("shows the server's reason when the move fails", async () => {
  answer({ mode: "move", endedRoles: [] });
  await startThreadMove(ref, target);
  vi.mocked(runAtomCommand).mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error("The project is busy."))) as never,
  );
  await useQuestion.getState().question?.buttons[0]?.run();
  expect(toastManager.add).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Could not move the thread",
      description: "The project is busy.",
    }),
  );
});

it("uses the same explicit workspace on the plan and the move request", async () => {
  const destinationWorkspace = { environmentId: ref.environmentId, workspaceId: "studio" };
  answer({ mode: "move", endedRoles: [] });
  await startThreadMove(ref, { projectId: null, destinationWorkspace, label: "Studio" });
  const question = useQuestion.getState().question;
  expect(question?.lines).toContain("It keeps its history and continues in the same folder.");
  answer({ threadId: ref.threadId });
  // No workspace reload data is needed for this fixture.
  vi.mocked(runAtomCommand).mockResolvedValueOnce(AsyncResult.success({ workspaces: [] }) as never);
  await question?.buttons[0]?.run();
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

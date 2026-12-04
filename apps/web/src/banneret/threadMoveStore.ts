// Banneret Hub: moving a thread, and the one question dialog the move and the orchestrator
// changes share. A question is closed, then open; its button makes it busy; it closes when the
// button's work ends. Nothing stays open after a failure: the work reports its own toast.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_THREAD_MOVE_WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadMoveInput,
  type ThreadMovePlan,
  type ThreadMoveResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { moveQuestion } from "./threadMove.logic";
import { loadEnvironmentWorkspaces } from "./workspacesStore";

const planCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:thread-move-plan",
  tag: BANNERET_THREAD_MOVE_WS_METHODS.plan,
});
const moveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:thread-move",
  tag: BANNERET_THREAD_MOVE_WS_METHODS.move,
});
const copyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:thread-copy",
  tag: BANNERET_THREAD_MOVE_WS_METHODS.copy,
});

export interface QuestionButton {
  readonly label: string;
  /** The button that most likely answers the question; the dialog draws it filled. */
  readonly primary?: boolean;
  readonly run: () => Promise<void>;
}

export interface Question {
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
  readonly buttons: ReadonlyArray<QuestionButton>;
}

export const useQuestion = create<{ question: Question | null; busy: boolean }>(() => ({
  question: null,
  busy: false,
}));

export const askQuestion = (question: Question) => useQuestion.setState({ question, busy: false });
export const closeQuestion = () => {
  if (!useQuestion.getState().busy) useQuestion.setState({ question: null });
};
export async function answerQuestion(button: QuestionButton) {
  useQuestion.setState({ busy: true });
  try {
    await button.run();
  } finally {
    useQuestion.setState({ question: null, busy: false });
  }
}

// Toasts and questions are raised from stores, which have no router. The mounted app lends its own.
let openThread: ((ref: ScopedThreadRef) => void) | null = null;
export const lendThreadNavigation = (open: typeof openThread) => {
  openThread = open;
};

const failure = (title: string, cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
};

export async function planThreadMove(
  environmentId: EnvironmentId,
  threadId: ScopedThreadRef["threadId"],
  projectId: ProjectId | null,
  destinationWorkspace?: ThreadMoveInput["destinationWorkspace"],
): Promise<ThreadMovePlan | null> {
  const result = await runAtomCommand(appAtomRegistry, planCommand, {
    environmentId,
    input: { threadId, projectId, ...(destinationWorkspace ? { destinationWorkspace } : {}) },
  });
  if (result._tag === "Success") return result.value;
  failure("Could not move the thread", result.cause);
  return null;
}

/** Asks, then moves the thread or copies it. A thread that cannot move is told why. */
export async function startThreadMove(
  ref: ScopedThreadRef,
  target: Pick<ThreadMoveInput, "projectId" | "destinationWorkspace"> & { readonly label: string },
) {
  const { projectId, destinationWorkspace } = target;
  const plan = await planThreadMove(
    ref.environmentId,
    ref.threadId,
    projectId,
    destinationWorkspace,
  );
  if (!plan) return;
  if (plan.mode === "refused") {
    toastManager.add({
      type: "error",
      title: "Could not move the thread",
      description: plan.reason ?? "This thread cannot move.",
    });
    return;
  }
  const title = readThreadShell(ref)?.title ?? "this thread";
  const question = moveQuestion({
    threadTitle: title,
    targetLabel: target.label,
    plan,
    keepFolder: destinationWorkspace !== undefined,
  });
  const copying = plan.mode === "copy";
  askQuestion({
    title: question.title,
    lines: question.lines,
    buttons: [
      {
        label: question.confirm,
        primary: true,
        run: async () => {
          const result = await runAtomCommand(
            appAtomRegistry,
            copying ? copyCommand : moveCommand,
            {
              environmentId: ref.environmentId,
              input: {
                threadId: ref.threadId,
                projectId,
                ...(destinationWorkspace ? { destinationWorkspace } : {}),
              },
            },
          );
          if (result._tag === "Failure")
            return failure(
              copying ? "Could not copy the thread" : "Could not move the thread",
              result.cause,
            );
          if (destinationWorkspace) void loadEnvironmentWorkspaces(ref.environmentId);
          const copy: ThreadMoveResult = result.value;
          const opened = { environmentId: ref.environmentId, threadId: copy.threadId };
          toastManager.add({
            type: "success",
            title: copying ? `Copied into ${target.label}` : `Moved to ${target.label}`,
            ...(copying
              ? { actionProps: { children: "Open the copy", onClick: () => openThread?.(opened) } }
              : {}),
          });
        },
      },
    ],
  });
}

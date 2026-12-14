// Banneret Hub: moving a thread, and the question dialog the orchestrator changes use. A question is
// closed, then open; its button makes it busy; it closes when the button's work ends. Nothing stays
// open after a failure: the work reports its own toast.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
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
import { paletteGone } from "./paletteGone";
import { readProject, readProjects, readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { readFeature } from "./featuresStore";
import { useScratchOwners } from "./scratchOwnership";
import { movePlaces, type MovePlace, type MoveTarget } from "./threadMove.logic";
import { workspaceIdForThread } from "./workspaces.logic";
import { currentWorkspaces, loadEnvironmentWorkspaces } from "./workspacesStore";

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
export const navigateToThread = (ref: ScopedThreadRef) => openThread?.(ref);

const failure = (title: string, cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
};

/** What a move would do. Quietly, a failure reads as a refusal with its reason instead of a toast. */
export async function planThreadMove(
  environmentId: EnvironmentId,
  threadId: ScopedThreadRef["threadId"],
  projectId: ProjectId | null,
  destinationWorkspace?: ThreadMoveInput["destinationWorkspace"],
  quiet = false,
): Promise<ThreadMovePlan | null> {
  const result = await runAtomCommand(appAtomRegistry, planCommand, {
    environmentId,
    input: { threadId, projectId, ...(destinationWorkspace ? { destinationWorkspace } : {}) },
  });
  if (result._tag === "Success") return result.value;
  if (!quiet) {
    failure("Could not move the thread", result.cause);
    return null;
  }
  const error = Cause.squash(result.cause);
  return {
    mode: "refused",
    reason: error instanceof Error ? error.message : String(error),
    endedRoles: [],
  };
}

/** The thread and its places, or null when this person cannot move it from here. */
export function moveSource(ref: ScopedThreadRef) {
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) return null;
  const thread = readThreadShell(ref);
  const project = thread
    ? readProject({ environmentId: ref.environmentId, projectId: thread.projectId })
    : null;
  if (!thread || !project) return null;
  const workspaces = currentWorkspaces();
  const sourceWorkspace = workspaceIdForThread(
    thread,
    project,
    workspaces,
    useScratchOwners.getState().byEnvironment,
  );
  if (
    sourceWorkspace === undefined ||
    !readFeature(ref.environmentId, sourceWorkspace, "threadTransfer")
  )
    return null;
  const groups = movePlaces({
    environmentId: ref.environmentId,
    project,
    sourceWorkspace,
    projects: readProjects(),
    workspaces,
    enabled: (id) => readFeature(ref.environmentId, id, "threadTransfer"),
    canCrossWorkspaces: readEnvironmentScope(ref.environmentId, AuthEnvironmentMaintainScope),
  });
  // Half of the thread menu's condition for "Continue on another machine…"; the picker adds whether this
  // client may move threads over links, which the thread's own state does not say.
  const canContinue =
    threadCanStartHandoff(thread.handoff) && threadRuntimeCanArchive(thread.runtime);
  return { title: thread.title, project, sourceWorkspace, groups, canContinue };
}

export type MoveSource = NonNullable<ReturnType<typeof moveSource>>;

/** The thread the Move to… picker is open for, its places, and what the server said about them. */
export const useMovePicker = create<{
  ref: ScopedThreadRef | null;
  source: MoveSource | null;
  plans: Readonly<Record<string, ThreadMovePlan>>;
}>(() => ({ ref: null, source: null, plans: {} }));
let asked = new Map<string, Promise<ThreadMovePlan>>();
export const closeMovePicker = () => {
  asked = new Map();
  useMovePicker.setState({ ref: null, source: null, plans: {} });
};

const undoActionId = (ref: ScopedThreadRef) => `move-action:${scopedThreadKey(ref)}`;
const undoWarningId = (ref: ScopedThreadRef) => `move-undo:${scopedThreadKey(ref)}`;

/**
 * Opens the picker. It asks once per other workspace, about its No project and its first project,
 * whether the whole workspace refuses the thread.
 */
export async function openMovePicker(ref: ScopedThreadRef) {
  const source = moveSource(ref);
  if (!source) return;
  // Opened from the command palette, the picker waits until the palette's focus return is done.
  await paletteGone();
  // The warning directs the user here and can cover the destinations on narrow screens.
  toastManager.close(undoWarningId(ref));
  asked = new Map();
  useMovePicker.setState({ ref, source, plans: {} });
  for (const workspace of source.groups)
    if (workspace.id !== source.sourceWorkspace && !workspace.reason)
      for (const place of workspace.places.slice(0, 2)) void askMovePlan(place);
}

/** What moving to a place would do. It asks the server once per place while the picker is open. */
export function askMovePlan(place: MovePlace): Promise<ThreadMovePlan> {
  const { ref } = useMovePicker.getState();
  const round = asked;
  const known = round.get(place.key);
  if (known) return known;
  if (!ref) return Promise.resolve({ mode: "refused", endedRoles: [] });
  const pending = planThreadMove(
    ref.environmentId,
    ref.threadId,
    place.target.projectId,
    place.target.destinationWorkspace,
    true,
  ).then((answer) => {
    const plan: ThreadMovePlan = answer ?? { mode: "refused", endedRoles: [] };
    if (asked === round)
      useMovePicker.setState((state) => ({ plans: { ...state.plans, [place.key]: plan } }));
    return plan;
  });
  round.set(place.key, pending);
  return pending;
}

// Creating a worktree can take seconds. Avoid flashing a notice for quick moves.
async function withMoveProgress<T>(title: string, run: () => Promise<T>): Promise<T> {
  let id: ReturnType<typeof toastManager.add> | undefined;
  const timer = setTimeout(() => {
    id = toastManager.add({ type: "loading", title, timeout: 0 });
  }, 600);
  try {
    return await run();
  } finally {
    clearTimeout(timer);
    if (id !== undefined) toastManager.close(id);
  }
}

/**
 * Moves the thread, or copies it when it has a folder of its own. A move's toast offers Undo, which
 * moves it back the same way. A thread that cannot move is told why.
 */
export async function moveThread(
  ref: ScopedThreadRef,
  target: MoveTarget & { readonly label: string },
  options: {
    readonly plan?: ThreadMovePlan;
    readonly undo?: MoveTarget & { label: string };
    /** Undo restores the original move; a copy would leave the thread where it is. */
    readonly neverCopy?: boolean;
  } = {},
) {
  const { projectId, destinationWorkspace } = target;
  const plan =
    options.plan ??
    (await planThreadMove(ref.environmentId, ref.threadId, projectId, destinationWorkspace));
  if (!plan) return;
  if (plan.mode === "refused") {
    toastManager.add({
      type: "error",
      title: "Could not move the thread",
      description: plan.reason ?? "This thread cannot move.",
    });
    return;
  }
  if (plan.mode === "copy" && options.neverCopy) {
    toastManager.add({
      type: "error",
      id: undoWarningId(ref),
      title: "Could not undo the move",
      description:
        "This thread has files in its own folder. Choose Move to… to copy the conversation.",
    });
    return;
  }
  const copying = plan.mode === "copy";
  const result = await withMoveProgress(
    copying ? `Copying into ${target.label}…` : `Moving to ${target.label}…`,
    () =>
      runAtomCommand(appAtomRegistry, copying ? copyCommand : moveCommand, {
        environmentId: ref.environmentId,
        input: {
          threadId: ref.threadId,
          projectId,
          ...(destinationWorkspace ? { destinationWorkspace } : {}),
        },
      }),
  );
  if (result._tag === "Failure")
    return failure(
      copying ? "Could not copy the thread" : "Could not move the thread",
      result.cause,
    );
  if (destinationWorkspace) void loadEnvironmentWorkspaces(ref.environmentId);
  const copy: ThreadMoveResult = result.value;
  const opened = { environmentId: ref.environmentId, threadId: copy.threadId };
  const undo = options.undo;
  let undoRequested = false;
  toastManager.add({
    type: "success",
    title: copying ? `Copied into ${target.label}` : `Moved to ${target.label}`,
    ...(copying
      ? { actionProps: { children: "Open the copy", onClick: () => navigateToThread(opened) } }
      : undo
        ? {
            id: undoActionId(ref),
            actionProps: {
              children: "Undo",
              onClick: () => {
                if (undoRequested) return;
                undoRequested = true;
                toastManager.close(undoActionId(ref));
                void moveThread(ref, undo, { neverCopy: true });
              },
            },
          }
        : {}),
  });
}

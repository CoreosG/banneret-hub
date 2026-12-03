// Banneret Hub: take and release from the Task dialog and the Board. The server's LeaseService writes to
// the tracker; one in-memory entry per page relay and task keeps the dialog and the card on the same
// operation (checking, running, settled; a stale answer is dropped by its sequence number). Each call runs
// on the machine leaseRoute.logic picked, with that machine's own reference.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  TASK_LEASE_WS_METHODS,
  type EnvironmentId,
  type ProjectLeaseSelection,
  type RetryProjectStatusInput,
  type TaskLeaseRef,
  type ScopedThreadRef,
  type TaskLeaseReleaseInput,
  type TaskLeaseResult,
  type TaskLeaseStatus,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type RelayTarget, relayKey } from "./enrolmentStore";
import {
  leaseFailureMessage,
  outcomeMessage,
  outcomeTone,
  type LeaseCallFailure,
} from "./lease.logic";
import { showNoModelToast } from "./noModel";
import { showNoOrchestratorToast } from "./orchestratorSetupStore";
import { selectOrchestrator } from "./orchestratorStore";
import { machineAgent, type LeaseMachine } from "./leaseRoute.logic";

const checkCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-lease:check",
  tag: TASK_LEASE_WS_METHODS.check,
});
export const takeCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-lease:take",
  tag: TASK_LEASE_WS_METHODS.take,
});
const releaseCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-lease:release",
  tag: TASK_LEASE_WS_METHODS.release,
});
const finishCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-lease:finish",
  tag: TASK_LEASE_WS_METHODS.finish,
});
const withdrawCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-lease:withdraw",
  tag: TASK_LEASE_WS_METHODS.withdraw,
});

export type LeaseCall<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const failureOf = (cause: Cause.Cause<unknown>): LeaseCallFailure => {
  const error = Cause.squash(cause);
  if (typeof error !== "object" || error === null) return { tag: null, detail: null };
  const tag = "_tag" in error && typeof error._tag === "string" ? error._tag : null;
  const detail = "detail" in error && typeof error.detail === "string" ? error.detail : null;
  return { tag, detail };
};

async function call<A>(run: Promise<AtomCommandResult<A, unknown>>): Promise<LeaseCall<A>> {
  try {
    const result = await run;
    return result._tag === "Success"
      ? { ok: true, value: result.value }
      : { ok: false, message: leaseFailureMessage(failureOf(result.cause)) };
  } catch {
    return { ok: false, message: leaseFailureMessage({ tag: null, detail: null }) };
  }
}

/**
 * Every lease call the Hub makes; tests replace them. Each names the relay whose person acts, so the
 * server checks the tracker login against that company's account.
 */
export const leaseRpc = {
  check: (
    { environmentId, relayOrigin }: RelayTarget,
    ref: LeaseMachine["ref"],
  ): Promise<LeaseCall<TaskLeaseStatus>> =>
    call(
      runAtomCommand(appAtomRegistry, checkCommand, {
        environmentId,
        input: { ...ref, relayOrigin },
      }),
    ),
  /** `agent` names the machine in the claim line. */
  take: (
    { environmentId, relayOrigin }: RelayTarget,
    ref: LeaseMachine["ref"],
    agent: string,
    handoffTaskId?: string,
    takeover?: true,
    projectBoard?: ProjectLeaseSelection,
  ): Promise<LeaseCall<TaskLeaseResult>> =>
    call(
      runAtomCommand(appAtomRegistry, takeCommand, {
        environmentId,
        input: {
          ...ref,
          relayOrigin,
          agent,
          ...(handoffTaskId ? { handoffTaskId } : {}),
          ...(takeover && { takeover }),
          ...(projectBoard && { projectBoard }),
        },
      }),
    ),
  release: (
    { environmentId, relayOrigin }: RelayTarget,
    input: TaskLeaseReleaseInput,
  ): Promise<LeaseCall<TaskLeaseResult>> =>
    call(
      runAtomCommand(appAtomRegistry, releaseCommand, {
        environmentId,
        input: { ...input, relayOrigin },
      }),
    ),
  retryStatus: async (
    where: RelayTarget,
    input: RetryProjectStatusInput,
    ref: LeaseMachine["ref"],
  ): Promise<LeaseCall<void>> => {
    const result = await call(
      runAtomCommand(appAtomRegistry, takeCommand, {
        environmentId: where.environmentId,
        input: {
          ...ref,
          relayOrigin: input.relayOrigin,
          projectBoard: input.projectBoard,
          retryProjectStatus: input.change,
        },
      }),
    );
    return result.ok ? { ok: true, value: undefined } : result;
  },
  finish: (
    { environmentId, relayOrigin }: RelayTarget,
    ref: LeaseMachine["ref"],
  ): Promise<LeaseCall<TaskLeaseResult>> =>
    call(
      runAtomCommand(appAtomRegistry, finishCommand, {
        environmentId,
        input: { ...ref, relayOrigin },
      }),
    ),
  withdraw: (
    { environmentId, relayOrigin }: RelayTarget,
    ref: LeaseMachine["ref"],
  ): Promise<LeaseCall<TaskLeaseResult>> =>
    call(
      runAtomCommand(appAtomRegistry, withdrawCommand, {
        environmentId,
        input: { ...ref, relayOrigin },
      }),
    ),
};

export type LeaseOperation = "take" | "takeover" | "release" | "finish" | "withdraw";

export interface LeaseNotice {
  readonly destination?: ScopedThreadRef;
  readonly tone: "ok" | "warn" | "error";
  readonly message: string;
  readonly at: number;
}

export type LeasePhase =
  | { readonly kind: "checking" }
  | { readonly kind: "running"; readonly operation: LeaseOperation; readonly startedAt: number }
  | { readonly kind: "settled" };

type ProjectProblem = {
  readonly selection: ProjectLeaseSelection;
  readonly machine: LeaseMachine;
  readonly message: string;
} & (
  | { readonly kind: "draft" }
  | { readonly kind: "status"; readonly change: RetryProjectStatusInput["change"] }
);

export interface LeaseEntry {
  readonly seq: number;
  readonly phase: LeasePhase;
  /** The last answer for this task, from `statusOn`; null before the first one there. */
  readonly status: TaskLeaseStatus | null;
  /** The machine that gave `status`: a check on another machine starts from nothing. */
  readonly statusOn: EnvironmentId | null;
  readonly notice: LeaseNotice | null;
  readonly projectProblem?: ProjectProblem | undefined;
  /** When this window last finished a take; the board shows "Taken by you" until the snapshot agrees. */
  readonly takenAt: number | null;
  /**
   * The machine this window took the task on; release, finish and withdraw go there. Set by a take that
   * won or stopped half way, cleared by a release, withdrawal or lost race, forgotten on reload.
   */
  readonly heldOn: EnvironmentId | null;
}

interface LeaseStoreState {
  readonly entries: Readonly<Record<string, LeaseEntry>>;
}

export const useLeaseStore = create<LeaseStoreState>(() => ({ entries: {} }));

const leaseKey = (target: RelayTarget, taskId: string) => `${relayKey(target)}\u0000${taskId}`;

const entryOf = (key: string): LeaseEntry | undefined => useLeaseStore.getState().entries[key];

const put = (key: string, entry: LeaseEntry) =>
  useLeaseStore.setState((state) => ({ entries: { ...state.entries, [key]: entry } }));

/** Applies an answer only while the call that asked is still the latest one for the task. */
const settle = (key: string, seq: number, change: (entry: LeaseEntry) => LeaseEntry) => {
  const entry = entryOf(key);
  if (entry === undefined || entry.seq !== seq) return;
  put(key, change(entry));
};

export function useLeaseEntry(target: RelayTarget, taskId: string): LeaseEntry | undefined {
  return useLeaseStore((state) => state.entries[leaseKey(target, taskId)]);
}

/**
 * Reads who holds the task now. Does nothing while an operation runs. A check that opens the task
 * clears the last notice; the check after a failed operation keeps it.
 */
export async function checkLease(
  target: RelayTarget,
  taskId: string,
  machine: LeaseMachine,
  options: { readonly keepNotice?: boolean } = {},
): Promise<void> {
  const key = leaseKey(target, taskId);
  const entry = entryOf(key);
  if (entry?.phase.kind === "running") return;
  const seq = (entry?.seq ?? 0) + 1;
  const sameMachine = entry?.statusOn === machine.environmentId;
  put(key, {
    seq,
    phase: { kind: "checking" },
    status: sameMachine ? (entry?.status ?? null) : null,
    statusOn: machine.environmentId,
    notice: options.keepNotice === true ? (entry?.notice ?? null) : null,
    projectProblem: entry?.projectProblem,
    takenAt: entry?.takenAt ?? null,
    heldOn: entry?.heldOn ?? null,
  });
  const answer = await leaseRpc.check(on(target, machine), machine.ref);
  settle(key, seq, (current) =>
    answer.ok
      ? { ...current, phase: { kind: "settled" }, status: answer.value }
      : {
          ...current,
          phase: { kind: "settled" },
          notice: { tone: "error", message: answer.message, at: Date.now() },
        },
  );
}

/** The call's target: the machine's environment, acting for the page's relay. */
const on = (target: RelayTarget, machine: LeaseMachine): RelayTarget => ({
  environmentId: machine.environmentId,
  relayOrigin: target.relayOrigin,
});

/** Which machine holds the task after an operation's answer. */
const heldAfter = (result: TaskLeaseResult, machine: LeaseMachine): EnvironmentId | null =>
  result.outcome === "taken" || result.outcome === "incomplete" ? machine.environmentId : null;

/** Runs one operation on `machine`. A second one on the same task while it runs does nothing. */
export async function runLease(
  target: RelayTarget,
  taskId: string,
  machine: LeaseMachine,
  operation: LeaseOperation,
  release?: Omit<TaskLeaseReleaseInput, keyof TaskLeaseRef | "relayOrigin">,
  handoffTaskId?: string,
  projectBoard?: ProjectLeaseSelection,
): Promise<LeaseCall<TaskLeaseResult>> {
  const where = on(target, machine);
  const ref = machine.ref;
  const call = (kind: LeaseOperation): Promise<LeaseCall<TaskLeaseResult>> => {
    switch (kind) {
      case "take":
        return projectBoard
          ? leaseRpc.take(
              where,
              ref,
              machineAgent(machine.label),
              handoffTaskId,
              undefined,
              projectBoard,
            )
          : leaseRpc.take(where, ref, machineAgent(machine.label), handoffTaskId);
      case "takeover":
        return leaseRpc.take(where, ref, machineAgent(machine.label), undefined, true);
      case "release":
        return release === undefined
          ? Promise.resolve({ ok: false, message: "Pick a reason to release the task." })
          : leaseRpc.release(where, {
              ...ref,
              ...release,
              relayOrigin: where.relayOrigin,
              ...(projectBoard && { projectBoard }),
            });
      case "finish":
        return leaseRpc.finish(where, ref);
      case "withdraw":
        return leaseRpc.withdraw(where, ref);
    }
  };
  const key = leaseKey(target, taskId);
  const entry = entryOf(key);
  if (entry?.phase.kind === "running") {
    return { ok: false, message: "Another change to this task is still running." };
  }
  const seq = (entry?.seq ?? 0) + 1;
  put(key, {
    seq,
    phase: { kind: "running", operation, startedAt: Date.now() },
    status: entry?.statusOn === machine.environmentId ? (entry?.status ?? null) : null,
    statusOn: machine.environmentId,
    notice: null,
    projectProblem: entry?.projectProblem,
    takenAt: entry?.takenAt ?? null,
    heldOn: entry?.heldOn ?? null,
  });
  const answer = await call(operation);
  if (answer.ok) {
    const result = answer.value;
    if (result.orchestratorThreadId)
      void selectOrchestrator(where, { action: "get", relayOrigin: where.relayOrigin });
    if (result.handoffFailure === "no_model") showNoModelToast(machine.environmentId);
    if (result.handoffFailure === "no_orchestrator") showNoOrchestratorToast(where);
    const message = outcomeMessage(result);
    settle(key, seq, () => ({
      seq,
      phase: { kind: "settled" },
      status: result.status,
      statusOn: machine.environmentId,
      notice:
        message === null
          ? null
          : {
              tone: outcomeTone(result),
              message,
              at: Date.now(),
              ...(result.orchestratorThreadId
                ? {
                    destination: {
                      threadId: result.orchestratorThreadId,
                      environmentId: machine.environmentId,
                    },
                  }
                : {}),
            },
      projectProblem:
        projectBoard && result.projectStatusProblem
          ? { kind: "status", selection: projectBoard, machine, ...result.projectStatusProblem }
          : projectBoard?.draftRepository && result.outcome !== "taken" && message
            ? { kind: "draft", selection: projectBoard, machine, message }
            : result.outcome === "taken" ||
                result.outcome === "released" ||
                result.outcome === "withdrawn"
              ? undefined
              : entry?.projectProblem,
      takenAt: result.outcome === "taken" ? Date.now() : null,
      heldOn: heldAfter(result, machine),
    }));
    return answer;
  }
  settle(key, seq, (current) => ({
    ...current,
    phase: { kind: "settled" },
    notice: { tone: "error", message: answer.message, at: Date.now() },
    projectProblem: projectBoard?.draftRepository
      ? { kind: "draft", selection: projectBoard, machine, message: answer.message }
      : current.projectProblem,
  }));
  // The tracker may have changed before the call failed; read it again rather than guess.
  if (!projectBoard?.draftRepository)
    await checkLease(target, taskId, machine, { keepNotice: true });
  return answer;
}

export async function retryProjectChange(target: RelayTarget, taskId: string): Promise<void> {
  const key = leaseKey(target, taskId);
  const entry = entryOf(key);
  const failure = entry?.projectProblem;
  if (!failure || entry.phase.kind === "running") return;
  if (failure.kind === "draft") {
    await runLease(
      target,
      taskId,
      failure.machine,
      "take",
      undefined,
      undefined,
      failure.selection,
    );
    return;
  }
  const seq = entry.seq + 1;
  put(key, {
    ...entry,
    seq,
    phase: { kind: "running", operation: failure.change.action, startedAt: Date.now() },
  });
  const result = await leaseRpc.retryStatus(
    on(target, failure.machine),
    {
      relayOrigin: target.relayOrigin,
      projectBoard: failure.selection,
      change: failure.change,
    },
    failure.machine.ref,
  );
  settle(key, seq, (current) => ({
    ...current,
    phase: { kind: "settled" },
    projectProblem: result.ok ? undefined : { ...failure, message: result.message },
  }));
}

export interface BoardLeaseContext {
  readonly selection: ProjectLeaseSelection;
  readonly takeStatus?: string | undefined;
  readonly releaseStatus?: string | undefined;
  readonly login: string;
}

/** The task whose Release dialog is open; null when closed. */
export interface ReleaseTarget {
  readonly project?: BoardLeaseContext | undefined;
  /** The relay (on its environment) the task belongs to. */
  readonly relay: RelayTarget;
  readonly taskId: string;
  readonly title: string;
  /** The machines that may release it, and the one picked when the dialog opened. */
  readonly machines: ReadonlyArray<LeaseMachine>;
  readonly chosen: LeaseMachine;
  /** The chosen machine holds the claim, so the dialog offers no other. */
  readonly held: boolean;
}

export const useReleaseDialogStore = create<{ readonly target: ReleaseTarget | null }>(() => ({
  target: null,
}));

export function openReleaseDialog(target: ReleaseTarget | null): void {
  useReleaseDialogStore.setState({ target });
}

/** A take, finish or withdraw waiting for the person to pick the machine; null when none is. */
export interface LeaseConfirmTarget {
  readonly triggerId?: string | undefined;
  readonly project?: BoardLeaseContext | undefined;
  readonly handoffId?: string;
  readonly source?: string | undefined;
  readonly openDestination?: boolean | undefined;
  readonly relay: RelayTarget;
  readonly taskId: string;
  readonly title: string;
  readonly operation: "take" | "takeover" | "finish" | "withdraw";
  readonly machines: ReadonlyArray<LeaseMachine>;
  readonly chosen: LeaseMachine;
}

export const useLeaseConfirmStore = create<{ readonly target: LeaseConfirmTarget | null }>(() => ({
  target: null,
}));

export function openLeaseConfirm(target: LeaseConfirmTarget | null): void {
  useLeaseConfirmStore.setState({ target });
}

import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  TASK_LEASE_WS_METHODS,
  type OrchestratorSelection,
  type OrchestratorDesignations,
  type EnvironmentId,
  TaskLeaseError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { create } from "zustand";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { showNoModelToast } from "./noModel";
import { showNoOrchestratorToast } from "./orchestratorSetupStore";

const isTaskLeaseError = Schema.is(TaskLeaseError);
function showFailure(title: string, cause: Cause.Cause<unknown>, environmentId: EnvironmentId) {
  const error = Cause.squash(cause);
  if (isTaskLeaseError(error) && error.reason === "no_model") {
    showNoModelToast(environmentId);
    return;
  }
  toastManager.add({
    type: "error",
    title,
    // The message alone: printing the error itself puts its class name in front.
    description: error instanceof Error ? error.message : String(error),
  });
}

const sandboxHandoffCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:sandbox-handoff",
  tag: TASK_LEASE_WS_METHODS.sandboxHandoff,
});
export async function sandboxHandoff(target: RelayTarget, taskId: string, requestId: string) {
  const result = await runAtomCommand(appAtomRegistry, sandboxHandoffCommand, {
    environmentId: target.environmentId,
    input: { relayOrigin: target.relayOrigin, taskId, requestId },
  });
  if (result._tag === "Success") return result.value;
  const error = Cause.squash(result.cause);
  if (isTaskLeaseError(error) && error.reason === "no_orchestrator")
    showNoOrchestratorToast(target);
  else showFailure("Could not send sandbox request", result.cause, target.environmentId);
  return null;
}

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:orchestrator",
  tag: TASK_LEASE_WS_METHODS.orchestrator,
});
export const useOrchestrators = create<{ byRelay: Record<string, OrchestratorDesignations> }>(
  () => ({
    byRelay: {},
  }),
);
const revisions = new Map<string, number>();
/** The relay origin that stands for the Personal workspace, which has no relay. */
export const PERSONAL_ORIGIN = "";
const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Local orchestrator designations",
  tag: TASK_LEASE_WS_METHODS.orchestratorChanges,
  idleTtlMs: 0,
});
export const orchestratorUpdates = {
  subscribe: ({ environmentId, relayOrigin }: RelayTarget, refresh: () => void) =>
    appAtomRegistry.subscribe(
      changes({ environmentId, input: relayOrigin === PERSONAL_ORIGIN ? {} : { relayOrigin } }),
      (result) => {
        if (AsyncResult.isSuccess(result)) refresh();
      },
      { immediate: true },
    ),
};

/** The call itself: the server's answer or its failure, with nothing shown. */
export async function callOrchestrator(target: RelayTarget, input: OrchestratorSelection) {
  const key = relayKey(target);
  const revision = (revisions.get(key) ?? 0) + 1;
  if (input.action === "get") revisions.set(key, revision);
  const { relayOrigin, ...rest } = input;
  const result = await runAtomCommand(appAtomRegistry, command, {
    environmentId: target.environmentId,
    input: relayOrigin === PERSONAL_ORIGIN ? (rest as OrchestratorSelection) : input,
  });
  if (result._tag === "Success") {
    if (input.action !== "get" || revisions.get(key) === revision) {
      if (input.action !== "get") revisions.set(key, (revisions.get(key) ?? 0) + 1);
      useOrchestrators.setState((s) => ({ byRelay: { ...s.byRelay, [key]: result.value } }));
    }
    return { ok: true as const, value: result.value };
  }
  return { ok: false as const, cause: result.cause };
}
export async function selectOrchestrator(target: RelayTarget, input: OrchestratorSelection) {
  const result = await callOrchestrator(target, input);
  if (result.ok) return result.value;
  if (input.action !== "get")
    showFailure("Could not select the orchestrator", result.cause, target.environmentId);
  return null;
}

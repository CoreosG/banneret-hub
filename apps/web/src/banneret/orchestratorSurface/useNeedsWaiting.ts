import { NEEDS_LOCATOR_WS_METHODS, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useChatRead } from "../chat/client";

const waiting = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:needs-waiting",
  tag: NEEDS_LOCATOR_WS_METHODS.waiting,
});

export function useNeedsWaiting(
  environmentId: EnvironmentId,
  workspaceId: string,
  parentThreadId: ThreadId,
  candidates: ReadonlyArray<{ id: ThreadId; updatedAt: string }>,
) {
  const key = JSON.stringify([
    environmentId,
    workspaceId,
    parentThreadId,
    candidates.map(({ id, updatedAt }) => [id, updatedAt]),
  ]);
  const pending = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, waiting, {
      environmentId,
      input: { workspaceId, parentThreadId },
    });
    return { key, rows: result._tag === "Success" ? result.value : [] };
  }, key);
  return pending.value?.key === key ? pending.value.rows : [];
}

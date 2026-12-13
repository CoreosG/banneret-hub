// A workflow resolves its default on the machine that owns the project. A continuation stays exact.
import { ProviderInstanceId, type ModelSelection, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { WorkflowAgentError } from "../../workflows/WorkflowAgents.ts";
import { WorkspaceAccounts } from "../accounts/Gate.ts";
import { remedies } from "../accounts/selection.ts";
import { UsageGuard } from "./Guard.ts";

export const refuseHeld = Effect.fn("UsageGuard.refuseHeld")(function* (
  project: string,
  selection: ModelSelection,
  threadId?: ThreadId,
  implicit = false,
) {
  const accounts = yield* WorkspaceAccounts;
  if (accounts) {
    const account = yield* accounts.resolve({
      projectId: project,
      threadId,
      implicit,
      instanceId: selection.instanceId,
      model: selection.model,
    });
    if ("hold" in account) return yield* new WorkflowAgentError({ reason: remedies[account.hold] });
    if (account.workspace !== undefined)
      return { ...selection, instanceId: ProviderInstanceId.make(account.id) };
  }
  const held = yield* (yield* UsageGuard).holds(project, selection);
  if (held !== undefined) return yield* new WorkflowAgentError({ reason: held });
  return selection;
});

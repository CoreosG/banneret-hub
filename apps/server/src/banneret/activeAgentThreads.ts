import {
  activeAgentThread,
  linkOriginIsFenced,
  UNASSIGNED_SCRATCH_OWNER,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { publicThread } from "./chat/recipeSetupPrivacy.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";

/** A link bearer can read its own work. The signed owner request can also read unfenced work. */
export function visibleLinkedAgentThread(
  thread: OrchestrationV2ThreadShell,
  sessionId: string,
  owner: boolean,
  unassigned: ReadonlySet<string>,
) {
  if (!publicThread(thread) || unassigned.has(thread.id)) return null;
  const origin = thread.linkOrigin;
  if (origin?.sessionId !== sessionId && (!owner || (origin && linkOriginIsFenced(origin))))
    return null;
  return activeAgentThread(thread);
}

export const readActiveAgentThreads = Effect.fn("BanneretAgentActivity.activeThreads")(function* (
  sessionId: string,
  owner: boolean,
) {
  const service = (yield* Effect.serviceOption(ThreadManagementService)).valueOrUndefined;
  if (!service) return undefined;
  const threadIds = (yield* service.listActiveShellIndex())
    .filter(({ mayBeLive }) => mayBeLive)
    .map(({ id }) => id);
  if (threadIds.length === 0) return [];
  const { threads } = yield* service.getShellSnapshot({ location: "active", threadIds });
  const owners = yield* readScratchOwners;
  const unassigned = new Set(
    Object.entries(owners).flatMap(([id, owner]) =>
      owner === UNASSIGNED_SCRATCH_OWNER ? [id] : [],
    ),
  );
  return threads.flatMap((shell) => {
    const active = visibleLinkedAgentThread(shell, sessionId, owner, unassigned);
    return active === null ? [] : [active];
  });
});

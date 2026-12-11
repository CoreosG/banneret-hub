import {
  activeAgentThread,
  linkOriginIsFenced,
  UNASSIGNED_SCRATCH_OWNER,
  type AuthMcpClientAccess,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { publicThread } from "./chat/recipeSetupPrivacy.ts";
import { reachableByDevice } from "./deviceGate.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";
import {
  filterPeerThreadWorkspaces,
  makeWorkspaceThreadListFilter,
} from "./workspaceThreadListFilter.ts";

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

export const readActiveAgentThreads = Effect.fn("BanneretAgentActivity.activeThreads")(
  function* (input: {
    readonly sessionId: string;
    readonly environmentId: EnvironmentId;
    readonly access: AuthMcpClientAccess;
    readonly owner: boolean;
  }) {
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
    const candidates = threads.flatMap((shell) => {
      const active = visibleLinkedAgentThread(shell, input.sessionId, input.owner, unassigned);
      return active === null ? [] : [{ id: shell.id, projectId: shell.projectId, active }];
    });
    if (input.owner || candidates.length === 0) return candidates.map(({ active }) => active);
    const reachable = yield* reachableByDevice(candidates, ({ id, projectId }) => ({
      threadId: id,
      projectId,
    }));
    const projects = (yield* Effect.serviceOption(ProjectService)).valueOrUndefined;
    const folders = (yield* Effect.serviceOption(ManagedProjectFolders)).valueOrUndefined;
    if (!projects || !folders) return undefined;
    const filter = yield* makeWorkspaceThreadListFilter.pipe(
      Effect.provideService(ManagedProjectFolders, folders),
    );
    const visible = yield* filterPeerThreadWorkspaces(
      filter,
      projects,
      input.environmentId,
      input.access,
      reachable,
    );
    return visible.map(({ active }) => active);
  },
);

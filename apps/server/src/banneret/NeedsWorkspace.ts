import {
  backgroundUserWait,
  ThreadId,
  type BanneretFeedNeedsItem,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { PERSONAL_KEY } from "./OrchestratorScope.ts";
import { makeWorkspaceResolver } from "./workspaceThreadListFilter.ts";

type ThreadPlace = Pick<OrchestrationV2ThreadShell, "id" | "projectId">;

/** Attribute a thread to its current project on this machine, including remotely delegated work. */
export const needsWorkspaceLookup = Effect.fn("BanneretNeeds.workspaceLookup")(function* (
  threads: ReadonlyArray<ThreadPlace>,
) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const projects = yield* ProjectService;
  const resolve = yield* makeWorkspaceResolver;
  const workspaceOf = yield* resolve(projects, environmentId, threads, {
    includePersonalWhenUnconfigured: true,
    requireKnownIdentity: true,
  });
  return (thread: ThreadPlace) => {
    const owner = workspaceOf?.(thread);
    return owner === null ? PERSONAL_KEY : owner?.id;
  };
});

export const scopedNeedsThreads = Effect.fn("BanneretNeeds.scopedThreads")(function* (
  workspaceId: string,
  ids: ReadonlyArray<ThreadId>,
) {
  const service = yield* ThreadManagementService;
  const shells = yield* Effect.forEach(ids, (id) =>
    service.getThreadShell(id).pipe(Effect.orElseSucceed(() => null)),
  );
  const live = shells.filter(
    (thread): thread is OrchestrationV2ThreadShell =>
      thread !== null && thread.archivedAt === null && thread.deletedAt === null,
  );
  if (live.length === 0) return new Map<ThreadId, OrchestrationV2ThreadShell>();
  const workspaceOf = yield* needsWorkspaceLookup(live);
  return new Map(
    live
      .filter((thread) => workspaceOf(thread) === workspaceId)
      .map((thread) => [thread.id, thread]),
  );
});

/**
 * What the thread waits on the person for: its open request, else a wait only they can end. That one
 * counts as a question, and `backgroundWait` says it has no card.
 */
export const pendingNeedsRequest = (thread: OrchestrationV2ThreadShell) => {
  const pending = thread.pendingRuntimeRequest;
  if (pending !== null && pending.kind !== "auth_refresh") return pending;
  const wait = backgroundUserWait(thread);
  return wait === null
    ? null
    : {
        id: wait.id,
        kind: "user_input" as const,
        createdAt: wait.since ?? thread.updatedAt,
        backgroundWait: true as const,
      };
};

export const filterVerifiedRelayNeeds = Effect.fn("BanneretNeeds.filterVerifiedRelayNeeds")(
  function* (
    workspaceId: string,
    environmentId: string,
    items: ReadonlyArray<BanneretFeedNeedsItem>,
  ) {
    const localThread = (item: BanneretFeedNeedsItem) =>
      item.deepLink?.environmentId === environmentId && item.deepLink.threadId
        ? ThreadId.make(item.deepLink.threadId)
        : undefined;
    // A relay's link, or a peer's presence, does not attest to a remote thread's current workspace.
    const scoped = items.filter((item) => {
      const threadItem = item.kind === "thread_question" || item.kind === "thread_approval";
      // Tracker comment approvals belong to the company feed and name no Hub thread.
      const trackerApproval =
        item.kind === "thread_approval" &&
        !item.deepLink &&
        item.url !== undefined &&
        URL.canParse(item.url) &&
        ["http:", "https:"].includes(new URL(item.url).protocol);
      return (
        localThread(item) !== undefined ||
        trackerApproval ||
        (!threadItem && !item.deepLink?.threadId)
      );
    });
    const ids = [
      ...new Set(
        scoped.flatMap((item) => {
          const id = localThread(item);
          return id === undefined ? [] : [id];
        }),
      ),
    ];
    if (ids.length === 0) return scoped;
    const threads = yield* scopedNeedsThreads(workspaceId, ids).pipe(
      Effect.orElseSucceed(() => new Map()),
    );
    return scoped.flatMap((item) => {
      const id = localThread(item);
      if (id === undefined) return [item];
      const thread = threads.get(id);
      if (thread === undefined) return [];
      const pending = pendingNeedsRequest(thread);
      if (item.kind === "thread_question")
        return pending?.kind === "user_input"
          ? [
              {
                ...item,
                title:
                  "backgroundWait" in pending
                    ? "An agent is waiting for you"
                    : "An agent is asking you a question",
              },
            ]
          : [];
      if (item.kind === "thread_approval")
        return pending != null && pending.kind !== "user_input"
          ? [{ ...item, title: "An agent needs your approval" }]
          : [];
      const delegated = thread.delegatedFrom || thread.lineage.relationshipToParent === "subagent";
      const status = thread.activityRunStatus ?? thread.status;
      const finished =
        thread.settledAt !== null ||
        thread.settledOverride === "settled" ||
        ["completed", "failed", "cancelled", "interrupted"].includes(status);
      return !delegated || !finished || pending !== null
        ? [{ ...item, title: "An item needs your attention" }]
        : [];
    });
  },
);

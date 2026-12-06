import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { isLinkedThread } from "../linkedThread.ts";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { threadWorkspace } from "../plugins/workspace.ts";

export const pauseRelayOrigin = Effect.fn("BanneretPause.relayOrigin")(
  function* (id: ThreadId, environment: EnvironmentId) {
    const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(id, []);
    if (thread.deletedAt || thread.archivedAt || isLinkedThread(thread) || thread.guestShare)
      return undefined;
    const workspace = yield* threadWorkspace(id, thread.projectId, environment);
    return workspace?.orchestrator ? workspace.owner?.relay?.origin : undefined;
  },
  Effect.orElseSucceed(() => undefined),
);

import type { ProjectId, ThreadHandoffError, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * Checked as a thread's move leaves, which can be after a turn ended. It refuses, or names the
 * company workspace the thread belongs to (null: the person's own). `fresh` is false for a move
 * that already sent its import, which has left and is no longer refused.
 */
export const DepartureCheck = Context.Reference<
  (
    thread: { readonly id: ThreadId; readonly projectId: ProjectId },
    fresh: boolean,
  ) => Effect.Effect<{ readonly workspaceId: string | null }, ThreadHandoffError>
>("t3/banneret/DepartureCheck", {
  defaultValue: () => () => Effect.succeed({ workspaceId: null }),
});

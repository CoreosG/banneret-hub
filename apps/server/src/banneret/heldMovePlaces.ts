import { type EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { threadWorkspace } from "./plugins/workspace.ts";

const placeOf = Effect.fn("Banneret.heldMovePlaces.placeOf")(function* (
  threadId: ThreadId,
  projectId: ProjectId,
  environment: EnvironmentId,
) {
  const project = yield* (yield* ProjectService).getShell(projectId);
  if (Option.isNone(project)) return null;
  const claimed = yield* threadWorkspace(threadId, projectId, environment);
  return {
    workspace: claimed?.owner?.name ?? "Personal",
    project: claimed?.scratch ? "No project" : project.value.title,
    scratch: claimed?.scratch === true,
  };
});

/**
 * Where a held `banneret_thread_move` takes its thread, named when the call is held: once the move
 * runs, the thread's live place is the destination, so the card would lose where it came from.
 */
export const heldMovePlaces = Effect.fn("Banneret.heldMovePlaces")(function* (
  threads: ThreadManagementService["Service"],
  caller: ThreadId,
  args: unknown,
  environment: EnvironmentId,
) {
  if (typeof args !== "object" || args === null) return undefined;
  const input = args as { action?: unknown; projectId?: unknown; threadId?: unknown };
  if (input.action !== "move" && input.action !== "copy") return undefined;
  const movedId = typeof input.threadId === "string" ? ThreadId.make(input.threadId) : caller;
  const moved = yield* threads.getThreadShell(movedId);
  if (!moved) return undefined;
  const from = yield* placeOf(moved.id, moved.projectId, environment);
  if (!from) return undefined;
  const to =
    typeof input.projectId === "string"
      ? yield* placeOf(moved.id, ProjectId.make(input.projectId), environment)
      : null;
  // No project keeps the thread in its own workspace; a project brings it into its owner's.
  const toPlace =
    to === null && typeof input.projectId === "string"
      ? "Unknown project"
      : to === null || to.scratch
        ? `${from.workspace} · No project`
        : `${to.workspace} · ${to.project}`;
  return { fromPlace: `${from.workspace} · ${from.project}`, toPlace };
});

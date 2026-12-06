import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { threadFolderMark } from "./scratchFolderCleanup.ts";

type ThreadFolder = Pick<OrchestrationV2ThreadShell, "id" | "worktreePath">;

/**
 * Whether the thread works in the folder No project made for it right under `root`
 * (`<root>/<date>-…-<mark>`). Splits on either separator, so a Windows path reads the same anywhere.
 */
const isThreadScratchFolder = (thread: ThreadFolder, root: string) => {
  const folder = thread.worktreePath;
  if (!folder) return false;
  const cut = Math.max(folder.lastIndexOf("/"), folder.lastIndexOf("\\"));
  const name = folder.slice(cut + 1).toLowerCase();
  return (
    cut > 0 &&
    /^\d{4}-\d{2}-\d{2}-/.test(name) &&
    name.includes(threadFolderMark(thread.id)) &&
    normalizeProjectPathForComparison(folder.slice(0, cut)) ===
      normalizeProjectPathForComparison(root)
  );
};

/**
 * Whether a thread is in No project: the home's, a root the server flags as an earlier one, or an
 * earlier root the flag missed, recognized by the thread's own No project folder inside it.
 */
export const isScratchThread = Effect.fn("Banneret.isScratchThread")(function* (
  thread: ThreadFolder & Pick<OrchestrationV2ThreadShell, "projectId">,
) {
  if (yield* (yield* ManagedProjectFolders).isScratchProject(thread.projectId)) return true;
  const shell = yield* (yield* ProjectService)
    .getShell(thread.projectId)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  return Option.exists(
    shell,
    (project) =>
      project.legacyScratch === true || isThreadScratchFolder(thread, project.workspaceRoot),
  );
});

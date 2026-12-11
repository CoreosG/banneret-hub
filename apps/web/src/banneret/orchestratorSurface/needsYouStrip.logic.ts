// Banneret Hub: which open items an orchestrator's own chat asks the person about.
import type { ThreadId } from "@t3tools/contracts";

import { byNewestChange, type OpenItemSummary } from "./openItems";
import type { OrchestratorRole } from "./role";

/** The items of the role this thread holds, and any it raised itself; newest change first. */
export function stripItems(
  items: ReadonlyArray<OpenItemSummary>,
  role: Pick<OrchestratorRole, "role" | "projectId">,
  threadId: ThreadId,
): ReadonlyArray<OpenItemSummary> {
  return items
    .filter(
      (item) =>
        item.thread === threadId ||
        (item.role === role.role && (role.role === "main" || item.project === role.projectId)),
    )
    .sort(byNewestChange);
}

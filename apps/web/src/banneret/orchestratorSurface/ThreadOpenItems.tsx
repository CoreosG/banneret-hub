// Banneret Hub: an orchestrator's open items also show in its own conversation, as the same expandable
// cards with the same actions as in the panel (they share one store, so an answer in one shows in the other).
import type { ScopedThreadRef } from "@t3tools/contracts";

import { scopeOf } from "../threadMenu";
import { OpenItemCard } from "./OpenItemCard";
import { byNewestChange, useOpenItems } from "./openItems";
import { useOrchestratorRole, type OrchestratorRole } from "./role";

export function ThreadOpenItems(thread: ScopedThreadRef) {
  const role = useOrchestratorRole(thread);
  return role ? <Cards thread={thread} role={role} /> : null;
}

function Cards(props: { readonly thread: ScopedThreadRef; readonly role: OrchestratorRole }) {
  const { thread, role } = props;
  const scope = scopeOf(role.environmentId, role.relayOrigin);
  const { items, details, open, act } = useOpenItems(
    thread.environmentId,
    scope?.workspaceId ?? "personal",
  );
  // The items of the role this thread holds: the main orchestrator's, or one project's.
  const mine = items
    .filter(
      (item) =>
        item.role === role.role && (role.role === "main" || item.project === role.projectId),
    )
    .sort(byNewestChange);
  if (mine.length === 0) return null;
  return (
    <section
      aria-label="Open items"
      data-testid="thread-open-items"
      className="mx-auto w-full max-w-208 px-3 py-2 sm:px-5"
    >
      <h3 className="mb-1.5 font-semibold text-muted-foreground text-xs">
        Open items waiting on you · {mine.length}
      </h3>
      {mine.map((item) => (
        <OpenItemCard key={item.id} item={item} detail={details[item.id]} onOpen={open} act={act} />
      ))}
    </section>
  );
}

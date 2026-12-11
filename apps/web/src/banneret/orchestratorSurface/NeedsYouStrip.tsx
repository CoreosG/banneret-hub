// Banneret Hub: "Needs you" at the top of an orchestrator's chat: the open items it owns or raised, one
// row each, which open into the same card as in the panel. It reads the panel's store, so an answer in
// one resolves the item in both. The thread header carries the count, which opens and closes the strip.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon, InboxIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { setMemoryPanel, useMemoryPanel } from "../chat/memoryPanel";
import { memoryThreadKey } from "../memoryCommand";
import { scopeOf } from "../threadMenu";
import { stripItems } from "./needsYouStrip.logic";
import { SourcedOpenItemCard } from "./OpenItemCard";
import { useOpenItems } from "./openItems";
import { useOrchestratorRole, type OrchestratorRole } from "./role";
import { toggleStrip, useStripFolded } from "./surfaceState";

function useStrip(thread: ScopedThreadRef, role: OrchestratorRole) {
  const open = useOpenItems(
    thread.environmentId,
    scopeOf(role.environmentId, role.relayOrigin)?.workspaceId ?? "personal",
  );
  return { ...open, items: stripItems(open.items, role, thread.threadId) };
}

/** The strip itself: pinned above the messages, scrolling inside its own height. */
export function Strip(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label="Needs you"
      data-testid="needs-you-strip"
      className="shrink-0 border-b bg-background"
    >
      <div className="chat-content-lane px-4">
        <button
          type="button"
          aria-expanded={props.expanded}
          onClick={props.onToggle}
          className="flex w-full cursor-pointer items-center gap-2 py-2 text-left font-semibold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 text-muted-foreground", !props.expanded && "-rotate-90")}
          />
          Needs you · {props.count}
        </button>
        {/* Hidden, not removed, so a half-written note survives folding the strip. */}
        <div
          hidden={!props.expanded}
          data-testid="needs-you-list"
          className="max-h-[min(24rem,40dvh)] overflow-y-auto overscroll-contain pb-1"
        >
          {props.children}
        </div>
      </div>
    </section>
  );
}

/** The header's count. */
export function CountButton(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="shrink-0 [-webkit-app-region:no-drag]"
      aria-label={`Needs you: ${props.count} waiting`}
      aria-expanded={props.expanded}
      title={props.expanded ? "Hide what needs you" : "Show what needs you"}
      onClick={props.onClick}
    >
      <InboxIcon aria-hidden />
      <span className="tabular-nums">{props.count}</span>
    </Button>
  );
}

/** Nothing in an ordinary thread, or while nothing waits. */
export function NeedsYouStrip(thread: ScopedThreadRef) {
  const role = useOrchestratorRole(thread);
  return role ? <Items key={scopedThreadKey(thread)} thread={thread} role={role} /> : null;
}

function Items({ thread, role }: { thread: ScopedThreadRef; role: OrchestratorRole }) {
  const { items, details, open, act } = useStrip(thread, role);
  const key = scopedThreadKey(thread);
  const folded = useStripFolded(key);
  const projects = useProjects();
  if (items.length === 0) return null;
  return (
    <Strip count={items.length} expanded={!folded} onToggle={() => toggleStrip(key)}>
      {items.map((item) => (
        <SourcedOpenItemCard
          key={item.id}
          environmentId={thread.environmentId}
          item={item}
          detail={details[item.id]}
          project={
            item.project
              ? projects.find(
                  (p) => p.environmentId === thread.environmentId && p.id === item.project,
                )?.title
              : undefined
          }
          onOpen={open}
          act={act}
        />
      ))}
    </Strip>
  );
}

export function NeedsYouCount({
  thread,
  role,
}: {
  thread: ScopedThreadRef;
  role: OrchestratorRole;
}) {
  const { items } = useStrip(thread, role);
  const key = scopedThreadKey(thread);
  const folded = useStripFolded(key);
  // The Memory panel covers the conversation, the strip included.
  const covered = useMemoryPanel((state) => Boolean(state[memoryThreadKey(thread)]));
  if (items.length === 0) return null;
  return (
    <CountButton
      count={items.length}
      expanded={!folded && !covered}
      onClick={() => {
        if (covered) setMemoryPanel(thread, false);
        if (!covered || folded) toggleStrip(key);
      }}
    />
  );
}

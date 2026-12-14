// Banneret Hub: the proposal funnel in the Memory panel (docs/hub/map/memory.md#the-proposal-funnel).
// A queued proposal shows where it came from and why it is in front of the person; the orchestrator's
// dropped candidates sit in a collapsed list the person can restore from. None of it adds to a badge:
// memory never interrupts.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { MemoryReviewNote, ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { countLabel } from "./countLabel";

const dropped = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-dropped",
  tag: "memory.dropped",
});
const restoreDropped = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-restore-dropped",
  tag: "memory.restoreDropped",
});

const held = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-held",
  tag: "memory.held",
});

/** The layer a note saves into, as the review screens name it. */
export function layerLabel(scope: string) {
  switch (scope) {
    case "chat":
      return "This chat";
    case "personal":
      return "Personal · all your workspaces";
    case "workspace":
      return "Workspace";
    case "project":
      return "Project";
    default:
      return scope;
  }
}

const roleLabel = {
  chat: "Chat",
  subagent: "Subagent",
  projectOrchestrator: "Project orchestrator",
  main: "Main orchestrator",
} as const;

type Funnel = NonNullable<MemoryReviewNote["funnel"]>;

/** "Chat › Project orchestrator › Main orchestrator": who passed it on. */
const chainLabel = (chain: Funnel["chain"]) =>
  chain.map((step) => `${roleLabel[step.role]} · ${step.title}`).join(" › ");

/** How often it came up, in the person's own words for a correction they typed again. */
function seenLabel(funnel: Pick<Funnel, "kind" | "seen">) {
  if (funnel.seen < 2) return undefined;
  return funnel.kind === "correction" ? `you said it ${funnel.seen}×` : `came up ${funnel.seen}×`;
}

/**
 * What the queue shows beside a proposal: its origin chain, how often it came up, the orchestrator's
 * one-line reason, and the layer it saves into (Personal says it applies in every workspace).
 */
export function FunnelLine({
  note,
  change,
}: {
  note: MemoryReviewNote;
  /** Moves the proposal to another layer. Offered only for the layers the server lists. */
  change?: ((scope: "project" | "workspace" | "personal") => Promise<void>) | undefined;
}) {
  const [moving, setMoving] = useState(false);
  const [failed, setFailed] = useState(false);
  const targets = note.funnel?.changeTo ?? [];
  // A proposal that did not come through the funnel keeps its row as it was, unless it reaches further.
  if (!note.funnel && note.scope !== "personal") return null;
  const seen = note.funnel ? seenLabel(note.funnel) : undefined;
  return (
    <div
      className="grid gap-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"
      data-memory-funnel
    >
      {note.funnel && (
        <p>
          {chainLabel(note.funnel.chain)}
          {seen && ` · ${seen}`}
        </p>
      )}
      {note.funnel?.kind === "candidate" && note.funnel.reason && (
        <p>Why it is here: {note.funnel.reason}</p>
      )}
      <div>
        Saves into <span data-memory-layer={note.scope}>{layerLabel(note.scope)}</span>
        {note.scope === "personal" && ". Applies in all your workspaces."}
        {change && targets.length > 0 && (
          <details data-memory-change className="ml-1 inline-block align-top">
            <summary className="cursor-pointer text-primary">Change</summary>
            <span className="mt-1 grid gap-0.5">
              {targets.map((layer) => (
                <button
                  key={layer}
                  type="button"
                  disabled={moving}
                  className="rounded border px-1.5 py-0.5 text-start hover:bg-accent"
                  onClick={async () => {
                    setMoving(true);
                    setFailed(false);
                    try {
                      await change(layer);
                    } catch {
                      setFailed(true);
                    }
                    setMoving(false);
                  }}
                >
                  {layerLabel(layer)}
                </button>
              ))}
            </span>
          </details>
        )}
      </div>
      {failed && (
        <p role="alert">
          It could not be moved. It may have changed, or that layer is not allowed.
        </p>
      )}
    </div>
  );
}

/** A short badge naming the layer, so a Personal note is never mistaken for the Personal workspace. */
export function LayerBadge({ scope }: { scope: string }) {
  return (
    <span
      data-memory-layer-badge={scope}
      className="inline-flex rounded border px-1 text-2xs leading-4 text-muted-foreground"
    >
      {scope === "personal" ? "Personal" : layerLabel(scope)}
    </span>
  );
}

/** Notes per layer, as one quiet line above the list. */
export function layerCounts(notes: readonly Pick<MemoryReviewNote, "scope">[]) {
  const counts = new Map<string, number>();
  for (const note of notes) counts.set(note.scope, (counts.get(note.scope) ?? 0) + 1);
  return ["project", "workspace", "personal"]
    .filter((scope) => counts.has(scope))
    .map((scope) => `${scope === "personal" ? "Personal" : layerLabel(scope)} ${counts.get(scope)}`)
    .join(" · ");
}

const daysLeft = (expiresAt: number) => Math.max(1, Math.ceil((expiresAt - Date.now()) / 86400000));

/**
 * Candidates an orchestrator dropped, kept seven days and collapsed. The person can restore one into the
 * queue; nothing here is a notification.
 */
export function DroppedByOrchestrator({
  environmentId,
  threadId,
  place,
  revision,
  refresh,
  canRestore,
}: ScopedThreadRef & {
  place: string | undefined;
  revision: number;
  refresh: () => void;
  /** Only the main orchestrator, for a verified person, restores; a project orchestrator only reads. */
  canRestore: boolean;
}) {
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, dropped, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not load dropped items.");
    return result.value;
  }, [environmentId, threadId, revision].join(":"));
  // Only what was read for this workspace and project, and nothing after a failed read.
  const items =
    list.error || place === undefined || !Array.isArray(list.value)
      ? []
      : list.value.filter((item) => item.place === place);
  if (!items.length) return null;
  return (
    <details data-memory-dropped className="rounded-lg border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Dropped by orchestrator ({items.length})
      </summary>
      <ul className="mt-2 divide-y">
        {items.map((item) => (
          <li key={item.key} className="grid min-w-0 gap-1 py-2">
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item.text}</p>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {chainLabel(item.chain)}
              {item.seen > 1 && ` · came up ${item.seen}×`}
            </p>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              Dropped: {item.reason || "No reason given."} · Kept{" "}
              {countLabel(daysLeft(item.expiresAt), "more day")}
            </p>
            {canRestore && (
              <div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  aria-label={`Restore ${item.key}`}
                  onClick={async () => {
                    setBusy(true);
                    setError(false);
                    const result = await runAtomCommand(appAtomRegistry, restoreDropped, {
                      environmentId,
                      input: { threadId, key: item.key },
                    });
                    setBusy(false);
                    if (result._tag === "Success") refresh();
                    else setError(true);
                  }}
                >
                  Restore
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-xs">
          Could not restore it. It may have changed or expired.
        </p>
      )}
    </details>
  );
}

/**
 * What an orchestrator is still holding, before it forwards or drops it. Read-only: the person reviews
 * what is forwarded, so there is nothing to confirm here. Only this workspace and project's rows show.
 */
export function HeldByOrchestrator({
  environmentId,
  threadId,
  place,
  revision,
}: ScopedThreadRef & { place: string | undefined; revision: number }) {
  const list = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, held, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not load held items.");
    return result.value;
  }, [environmentId, threadId, revision].join(":"));
  const items =
    list.error || place === undefined || !Array.isArray(list.value)
      ? []
      : list.value.filter((item) => item.place === place);
  if (!items.length) return null;
  return (
    <details data-memory-held className="rounded-lg border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Held by this orchestrator ({items.length})
      </summary>
      <ul className="mt-2 divide-y">
        {items.map((item) => (
          <li key={item.key} className="grid min-w-0 gap-1 py-2">
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {chainLabel(item.chain)}
              {item.seen > 1 && ` · came up ${item.seen}×`}
            </p>
            {item.reason && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                Why it is here: {item.reason}
              </p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The one line a chat shows for what it sent on: no card, no count in any badge. */
export function SentToOrchestrator({ sent }: { sent: number | undefined }) {
  return sent ? (
    <p data-memory-sent className="chat-content-lane text-xs text-muted-foreground">
      Sent to orchestrator
    </p>
  ) : null;
}

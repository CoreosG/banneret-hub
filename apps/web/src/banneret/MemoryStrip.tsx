import { MemoryModeNotice } from "./MemoryModeNotice";
import { WorkflowReview, workflowAction } from "./WorkflowReview";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { MemoryContradictionCard } from "./MemoryContradictionCard";
import { PromoteNotes } from "./PromoteNotes";
import { memoryCountsLabel } from "./memoryCounts";
import { MemoryPreferences } from "./MemoryPreferences";
import { ChatFollows } from "./ChatFollows";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type MemoryReviewNote,
  type MemoryReviewAction,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { useOrchestrators } from "./orchestratorStore";
import { relayKey, useEnrolmentView } from "./enrolmentStore";
import { useFeature, useThreadWorkspaceId } from "./featuresStore";
import { type ReactNode, useEffect, useState } from "react";
import { useAtomValue } from "@effect/atom-react";

import { MemoryTransfer } from "./MemoryTransfer";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import {
  useMemoryAvailability,
  memoryThreadKey,
  useMemoryCard,
  memoryCardQuery,
  setMemoryCard,
} from "./memoryCommand";
import type { TimelineCard } from "./timelineCards";
import { MemoryNotes, MemoryReview, useMemoryProposalReview } from "./MemoryReview";
import { DroppedByOrchestrator, SentToOrchestrator } from "./MemoryFunnel";
import { focusConversation, setMemoryPanel, useMemoryPanel } from "./chat/memoryPanel";
import { memoryChanged, useMemoryChanges } from "./memoryView";
type MemoryTimeline = {
  footer: ReactNode;
  pending: { count: number; content: ReactNode; canUndo: boolean };
  cards: readonly TimelineCard[];
  wrapTimeline: (timeline: ReactNode) => ReactNode;
};

const skills = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-skills",
  tag: "memory.skills",
});
const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-list",
  tag: "memory.list",
});
const review = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-review",
  tag: "memory.review",
});
const confirm = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:confirm-proposals",
  tag: "memory.confirmProposals",
});
const retargetNote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-retarget",
  tag: "memory.retarget",
});
const summary = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-summary",
  tag: "memory.summary",
});

/** Your notes stay readable here when the company's memory is somewhere else. */
function MemoryOwnerLine() {
  const enterprise = useEnterpriseFeed();
  const owner = enterprise?.feed.elsewhere?.memory;
  return owner ? (
    <p className="text-xs">
      {owner.owner === "external"
        ? `Memory is managed by ${owner.title}.`
        : `Memory is turned off at ${enterprise.workspace.name}.`}{" "}
      Agents here do not get these notes. Your own notes stay on this machine.
    </p>
  ) : null;
}

export function MemoryStrip(
  props: ScopedThreadRef & { renderTimeline?: (view: MemoryTimeline) => ReactNode },
) {
  const view = useMemoryStrip(props, false);
  return props.renderTimeline ? props.renderTimeline(view) : view.wrapTimeline(view.footer);
}

export function useMemoryStrip(
  { environmentId, threadId }: ScopedThreadRef,
  timelineCards: boolean,
  working = false,
  enabled = true,
) {
  const permitted = useAtomValue(summary.permissionAtom(environmentId));
  const expanded = useMemoryPanel((state) =>
    Boolean(state[memoryThreadKey({ environmentId, threadId })]),
  );
  const granted = useAtomValue(review.permissionAtom(environmentId));
  const prefix = relayKey({ environmentId, relayOrigin: "" });
  const designation = useOrchestrators(
    (state) =>
      Object.entries(state.byRelay).find(
        ([k, v]) =>
          k.startsWith(prefix) &&
          (v.main === threadId || Object.values(v.projects).includes(threadId)),
      )?.[0],
  );
  const origin = designation?.slice(prefix.length);
  const workspace = useEnrolmentView(environmentId, origin || null);
  const workspaceId = useThreadWorkspaceId(
    { environmentId, threadId },
    workspace?.workspaceId ?? null,
  );
  const orchestrators = useFeature(environmentId, workspaceId, "orchestrators");
  const memoryOn = useFeature(environmentId, workspaceId, "memory");
  const skillsOn = useFeature(environmentId, workspaceId, "skills");
  const allowed = enabled && permitted && memoryOn;
  const isDesignated = designation !== undefined;
  const [reads, setReads] = useState(0);
  const revision = reads + useMemoryChanges((state) => state.count);
  // A change made here is read again by every other memory view, such as the orchestrator panel.
  const refresh = (step: (n: number) => number) => {
    setReads(step);
    memoryChanged();
  };
  const scope = memoryThreadKey({ environmentId, threadId });
  const state = useChatRead(async () => {
    if (!allowed) return null;
    const result = await runAtomCommand(appAtomRegistry, summary, {
      environmentId,
      input: { threadId },
    });
    return { scope, counts: result._tag === "Success" ? result.value : null };
  }, [environmentId, threadId, allowed, isDesignated, orchestrators, revision, working].join(":"));
  const counts = state.value?.scope === scope ? state.value.counts : undefined;
  // Confirming and changing notes is a verified person's alone: the server says whether this is one, and
  // the screen shows the controls only then, whatever the session's grants are.
  const writable = granted && counts?.person === true;
  // Where these counts were read, from server state. Rows from another workspace or project are not shown.
  const place = counts?.place;
  const resolved = counts !== undefined;
  const visible =
    allowed && (!isDesignated || orchestrators) && counts != null && !counts.cardsOnly;
  // The server refuses a review when the company's memory belongs elsewhere.
  const memoryElsewhere = useEnterpriseFeed()?.feed.elsewhere?.memory !== undefined;
  const main = visible && Boolean(counts.main) && !memoryElsewhere;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other chats can change these server counts while this thread is idle
  useEffect(() => {
    if (!allowed || !resolved) return;
    const tick = () => {
      if (document.visibilityState === "visible") setReads((n) => n + 1);
    };
    const timer = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [allowed, resolved]);
  const ref = { environmentId, threadId };
  const query = useMemoryCard(memoryCardQuery(ref));
  const catalog = useChatRead(
    async () => {
      if (!skillsOn || !visible || query !== "skills") return [];
      const result = await runAtomCommand(appAtomRegistry, skills, {
        environmentId,
        input: { threadId },
      });
      if (result._tag !== "Success") throw new Error("Could not load skills.");
      return result.value;
    },
    [skillsOn, visible, query === "skills", revision, environmentId, threadId].join(":"),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish this mounted timeline's server authorization to its composer
  useEffect(() => {
    if (!resolved || !allowed) return;
    const key = memoryThreadKey({ environmentId, threadId });
    useMemoryAvailability.setState((state) => ({
      threads: { ...state.threads, [key]: visible },
      mains: { ...state.mains, [key]: main },
    }));
    return () =>
      useMemoryAvailability.setState((state) => {
        const threads = { ...state.threads };
        const mains = { ...state.mains };
        delete threads[key];
        delete mains[key];
        return { threads, mains };
      });
  }, [allowed, resolved, visible, main, environmentId, threadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard the open panel when this timeline loses access or unmounts
  useEffect(() => {
    if (visible) return () => setMemoryPanel({ environmentId, threadId }, false);
  }, [visible, environmentId, threadId]);
  const [reviewing, setReviewing] = useState(false);
  const loadNotes =
    (allowed && counts?.cardsOnly) ||
    (visible &&
      (timelineCards || query !== undefined || expanded || counts.proposed + counts.disputed > 0));
  const forTimeline = timelineCards && !expanded && query === undefined;
  const [undoReload, setUndoReload] = useState<{ scope: string; id: string }>();
  const undoId = undoReload?.scope === scope ? undoReload.id : undefined;
  const notes = useChatRead(
    async () => {
      if (!loadNotes) return null;
      const result = await runAtomCommand(appAtomRegistry, list, {
        environmentId,
        input: {
          threadId,
          pendingOnly: !timelineCards && !expanded && query === undefined,
          forTimeline,
        },
      });
      if (result._tag !== "Success") throw new Error("Could not load notes.");
      return { scope, notes: result.value, undoId };
    },
    [
      loadNotes,
      query !== undefined,
      expanded,
      revision,
      environmentId,
      threadId,
      working,
      undoId,
    ].join(":"),
  );
  // A failed read shows nothing, not the last value, and rows from another place are dropped.
  const loadedNotes =
    notes.value?.scope === scope && !notes.error && place !== undefined
      ? notes.value.notes.filter((note) => note.place === place)
      : undefined;
  /** Change: move a queued proposal to another layer; the server checks it against the sender's boxes. */
  async function retarget(
    note: Pick<MemoryReviewNote, "key" | "version">,
    scope: "project" | "workspace" | "personal",
  ) {
    const result = await runAtomCommand(appAtomRegistry, retargetNote, {
      environmentId,
      input: { threadId, key: note.key, version: note.version, scope },
    });
    refresh((n) => n + 1);
    if (result._tag !== "Success") throw new Error("Could not change the layer.");
  }
  async function apply(
    note: Pick<MemoryReviewNote, "key" | "version">,
    action: MemoryReviewAction,
  ) {
    const result = await runAtomCommand(appAtomRegistry, review, {
      environmentId,
      input: { threadId, key: note.key, version: note.version, action },
    });
    refresh((n) => n + 1);
    if (result._tag !== "Success") throw new Error("Could not save note.");
  }
  const restoring = undoId !== undefined && notes.value?.undoId !== undoId && !notes.error;
  const proposals = useMemoryProposalReview(scope, async (request) => {
    const result = await runAtomCommand(appAtomRegistry, confirm, {
      environmentId,
      input:
        "confirmationId" in request
          ? { threadId, confirmationId: request.confirmationId }
          : { threadId, notes: request.notes.map(({ key, version }) => ({ key, version })) },
    });
    if (result._tag === "Success" && "confirmationId" in request)
      setUndoReload({ scope, id: request.confirmationId });
    refresh((n) => n + 1);
    if (result._tag !== "Success") throw new Error("Proposals changed.");
    return result.value;
  });
  const reviewable = loadNotes ? (loadedNotes ?? []) : [];
  const pendingNotes = reviewable.filter(
    (note) => note.trust === "disputed" || note.trust === "proposed",
  );
  const canUndo = allowed && (proposals.undo.length > 0 || restoring);
  const count = pendingNotes.filter((note) => !proposals.resolved(note)).length;
  const pending = {
    count: forTimeline ? count : 0,
    canUndo: forTimeline && canUndo,
    content:
      restoring && !count && !proposals.undo.length ? (
        <p role="status" className="p-3 text-sm">
          Restoring proposals…
        </p>
      ) : (
        <MemoryNotes
          key={scope}
          notes={pendingNotes}
          threadId={threadId}
          expanded={false}
          writable={writable}
          apply={apply}
          proposals={proposals}
          retarget={retarget}
        />
      ),
  };
  const cards = reviewable.flatMap((note): TimelineCard[] =>
    note.trust !== "proposed" &&
    note.trust !== "disputed" &&
    note.origin?.threadId === threadId &&
    note.origin.turn
      ? [
          {
            turn: note.origin.turn,
            content: (
              <div className="chat-content-lane" key={note.key}>
                <MemoryReview
                  note={note}
                  writable={false}
                  apply={(action) => apply(note, action)}
                />
              </div>
            ),
          },
        ]
      : [],
  );
  const reviewCards =
    visible && query !== undefined ? (
      <section aria-label="Memory command" className="chat-content-lane rounded border p-3">
        <div className="flex justify-between">
          <strong>Memory</strong>
          <button onClick={() => setMemoryCard(ref)}>Close</button>
        </div>
        <label>
          Search notes{" "}
          <input type="search" value={query} onChange={(e) => setMemoryCard(ref, e.target.value)} />
        </label>
        {query === "skills" && (
          <>
            <strong>Effective skills</strong>
            {catalog.error && <p role="alert">{catalog.error}</p>}
            {catalog.value?.map((skill) => (
              <p key={skill.name}>
                {skill.name} · {skill.layer} · {skill.trust}
                {skill.locked && " · Locked by the company"}
                <br />
                {skill.description}
              </p>
            ))}
          </>
        )}
        {writable && (
          <MemoryTransfer {...ref} revision={revision} refresh={() => refresh((n) => n + 1)} />
        )}
        {notes.error && <p role="alert">{notes.error}</p>}
        {(loadedNotes || canUndo) && (
          <MemoryNotes
            expanded
            proposals={proposals}
            retarget={retarget}
            threadId={threadId}
            lockedSkills={(catalog.value ?? []).filter((s) => s.locked).map((s) => s.name)}
            notes={(loadedNotes ?? []).filter((n) =>
              query === "skills"
                ? n.kind === "skill"
                : (n.key + " " + n.text).toLowerCase().includes(query.toLowerCase()),
            )}
            writable={writable}
            apply={apply}
          />
        )}
      </section>
    ) : !timelineCards && (count > 0 || canUndo) ? (
      <div className="chat-content-lane">{pending.content}</div>
    ) : null;
  const workflow = main && writable && (
    <WorkflowReview
      runInHeader
      key={`workflow-${memoryThreadKey(ref)}`}
      {...ref}
      revision={revision}
      openProposal={(key) => {
        setMemoryCard(ref, key);
        setMemoryPanel(ref, false);
      }}
    />
  );
  const modeNotice = enabled && permitted && (
    <MemoryModeNotice
      key={`mode-${scope}`}
      {...ref}
      revision={JSON.stringify([revision, working, expanded])}
    />
  );
  const footer = (
    <>
      {visible &&
        counts.reminders?.contradictions?.map((c) => (
          <MemoryContradictionCard
            key={c.id}
            conflict={c}
            writable={writable}
            apply={(action) => apply(c.a, action)}
          />
        ))}
      {main && writable && (
        <PromoteNotes
          key={`promote-${scope}`}
          threadRef={ref}
          promote={counts?.promote}
          refresh={() => refresh((n) => n + 1)}
        />
      )}
      {(!expanded || !visible) && modeNotice}
      {!expanded && workflow}
      {allowed && counts?.cardsOnly && <SentToOrchestrator sent={counts.sent} />}
      {allowed && counts?.cardsOnly && !!counts.omitted && (
        <p className="chat-content-lane text-xs text-muted-foreground">
          {counts.omitted} {counts.omitted === 1 ? "note" : "notes"} did not fit
        </p>
      )}
      {reviewCards}
    </>
  );
  const wrapTimeline = (timeline: ReactNode) => (
    <>
      {visible && expanded && (
        <section
          aria-label="Memory"
          data-banneret-memory-panel
          className="absolute inset-0 z-[19] flex min-h-0 flex-col bg-background"
        >
          <div data-memory-header className="shrink-0 overflow-hidden border-b border-border">
            <div className="chat-content-lane flex items-center gap-3 px-4 py-3 text-sm">
              <h2 className="font-semibold">Memory</h2>
              <Button
                size="xs"
                variant="outline"
                autoFocus
                onClick={(event) => {
                  focusConversation(event.currentTarget);
                  setMemoryPanel(ref, false);
                }}
              >
                Close Memory
              </Button>
            </div>
          </div>
          <div data-memory-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="chat-content-lane grid min-w-0 gap-2 px-4 py-3 text-xs">
              {modeNotice}
              <p className="text-muted-foreground">Stored unencrypted on this machine</p>
              {counts.total === 0 ? (
                <p>Notes will appear here when an agent saves something to remember.</p>
              ) : (
                <p>{memoryCountsLabel(counts)}</p>
              )}
              {main && writable && (
                <div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={reviewing}
                    onClick={async () => {
                      setReviewing(true);
                      try {
                        await workflowAction(ref, "run");
                      } catch {
                        toastManager.add({
                          type: "error",
                          title: "Could not run the workflow review.",
                        });
                      }
                      setReviewing(false);
                    }}
                  >
                    Review my workflow
                  </Button>
                </div>
              )}
              {workflow}
              <MemoryOwnerLine />
              {counts.reminders && (
                <div>
                  Rule reminders: {counts.reminders.fired} fired · {counts.reminders.acknowledged}{" "}
                  acknowledged · {counts.reminders.contested} contested
                  {counts.reminders.latest.map((note) => (
                    <aside key={note.key} className="my-2 rounded border-l-2 bg-muted p-2">
                      <strong>Rule reminder · {note.key}</strong>
                      <blockquote className="whitespace-pre-wrap">{note.text}</blockquote>
                      <span>Source: {note.source}</span>
                    </aside>
                  ))}
                </div>
              )}
              {loadNotes && notes.error && <p role="alert">{notes.error}</p>}
              {main && writable && (
                <DroppedByOrchestrator
                  {...ref}
                  place={place}
                  revision={revision}
                  refresh={() => refresh((n) => n + 1)}
                  canRestore
                />
              )}
              {writable && <ChatFollows key={`follows-${scope}`} {...ref} working={working} />}
              {writable && <MemoryPreferences key={memoryThreadKey(ref)} {...ref} />}
              {((loadedNotes?.length ?? 0) > 0 || canUndo) && (
                <MemoryNotes
                  expanded
                  notes={loadedNotes ?? []}
                  writable={writable}
                  apply={apply}
                  proposals={proposals}
                  retarget={retarget}
                  threadId={threadId}
                />
              )}
            </div>
          </div>
        </section>
      )}
      <div className="contents" inert={visible && expanded}>
        {timeline}
      </div>
    </>
  );
  return { footer, pending, cards, wrapTimeline };
}

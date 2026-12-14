// Banneret Hub: the Orchestrator surface's Memory tab. At the main orchestrator it holds the one review
// queue (To review) for every project and layer, the candidates its orchestrators dropped, and a way into
// the Memory page. A project orchestrator sees its own dropped candidates and its notes, read-only, with a
// pointer to the queue. Nothing here adds to a badge: the count beside To review is a quiet number.
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { DroppedByOrchestrator, HeldByOrchestrator, layerCounts } from "../MemoryFunnel";
import { MemoryPageWithFiles } from "../MemoryFiles";
import { MemoryNotes } from "../MemoryReview";
import { useThreadSettings } from "../BanneretSettings";
import { useMemoryView } from "../memoryView";
import { SurfaceSection } from "./SurfaceSection";

import type { MemoryBox, ScopedThreadRef } from "@t3tools/contracts";

// The three note-carrying boxes, in map order.
const NOTE_BOXES: ReadonlyArray<MemoryBox> = ["project", "workspace", "personal"];
const BOX_LABEL: Record<string, string> = {
  project: "Project",
  workspace: "Workspace",
  personal: "Personal",
};

export function MemoryTab(props: {
  readonly threadRef: ScopedThreadRef;
  readonly main: boolean;
  readonly folded: ReadonlyArray<string>;
  readonly toggle: (section: string) => void;
}) {
  const view = useMemoryView(props.threadRef);
  // Read the thread's memory boxes so we can hint when confirmed notes from an off box are visible.
  const { state: settingsState, writable: settingsWritable } = useThreadSettings(props.threadRef);
  const [page, setPage] = useState(false);
  const { threadId } = props.threadRef;
  if (page)
    return (
      <MemoryPageWithFiles threadRef={props.threadRef} view={view} back={() => setPage(false)} />
    );
  const open = (id: string) => !props.folded.includes(id);
  const queue = view.notes.filter(
    (note) =>
      (note.trust === "proposed" && !view.proposals.resolved(note)) || note.trust === "disputed",
  );
  const settled = view.notes.filter((note) => note.trust !== "proposed");

  // Notes from an off box are still visible here because the person always sees their notes, but
  // agents in this chat don't receive them. When the settings loaded cleanly, name any such boxes.
  const memRow = settingsState?.memory?.[0];
  const disabledBoxes: MemoryBox[] =
    memRow && !settingsState?.warning && memRow.source !== "unavailable"
      ? NOTE_BOXES.filter(
          (box) =>
            !memRow.boxes.includes(box) &&
            settled.some((n) => n.scope === box && n.trust === "confirmed"),
        )
      : [];
  const editable = settingsWritable
    ? disabledBoxes.filter((box) => memRow?.choices.includes(box))
    : [];
  const disabledHint =
    disabledBoxes.length > 0
      ? disabledBoxes.map((b) => BOX_LABEL[b] ?? b).join(" and ") +
        (disabledBoxes.length === 1 ? " is" : " are") +
        " off for this chat. The agent won’t receive those notes." +
        (editable.length
          ? " Enable " +
            editable.map((b) => BOX_LABEL[b]).join(" and ") +
            " in Banneret settings → Memory."
          : "")
      : null;

  return (
    <div data-testid="memory-tab" className="text-sm">
      {view.error && (
        <p role="alert" className="px-3 py-2">
          {view.off ?? "Could not load memory."}
        </p>
      )}
      {props.main ? (
        <SurfaceSection
          id="memory-review"
          title="To review"
          count={queue.length}
          folded={!open("memory-review")}
          onToggle={() => props.toggle("memory-review")}
        >
          {queue.length > 0 || view.proposals.undo.length > 0 ? (
            <MemoryNotes
              expanded={false}
              notes={queue}
              threadId={threadId}
              writable={view.writable}
              apply={view.apply}
              proposals={view.proposals}
              retarget={view.retarget}
            />
          ) : (
            <p className="px-2 py-1 text-muted-foreground text-xs">Nothing is waiting for you.</p>
          )}
          <p className="px-2 pt-1 text-muted-foreground text-xs">
            Nothing here pings you. Memory never sends a notification.
          </p>
        </SurfaceSection>
      ) : (
        <p className="px-3 py-2 text-muted-foreground text-xs" data-memory-pointer>
          Proposals are reviewed at the main orchestrator, in its Memory tab.
        </p>
      )}
      {!props.main && (
        <div className="px-1.5 py-1.5">
          <HeldByOrchestrator {...props.threadRef} place={view.place} revision={view.revision} />
        </div>
      )}
      <div className="px-1.5 py-1.5">
        <DroppedByOrchestrator
          {...props.threadRef}
          place={view.place}
          revision={view.revision}
          refresh={view.refresh}
          canRestore={props.main && view.writable}
        />
      </div>
      <SurfaceSection
        id="memory-notes"
        title="Notes"
        count={settled.length}
        summary={open("memory-notes") ? undefined : layerCounts(settled) || undefined}
        folded={!open("memory-notes")}
        onToggle={() => props.toggle("memory-notes")}
      >
        {settled.length === 0 ? (
          <p className="px-2 py-1 text-muted-foreground text-xs">
            Notes will appear here when an agent saves something to remember.
          </p>
        ) : (
          <MemoryNotes
            expanded
            notes={settled}
            threadId={threadId}
            writable={false}
            apply={view.apply}
            proposals={view.proposals}
          />
        )}
        {disabledHint !== null && (
          <p className="px-2 pb-1 text-muted-foreground text-xs" data-disabled-box-hint>
            {disabledHint}
          </p>
        )}
        {props.main && (
          <div className="px-2 pt-1">
            <Button size="xs" variant="outline" onClick={() => setPage(true)}>
              Open the Memory page
            </Button>
          </div>
        )}
      </SurfaceSection>
    </div>
  );
}

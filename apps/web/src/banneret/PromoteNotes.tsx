// Banneret Hub: the "notes about you" card, wired. The main orchestrator of a company workspace offers
// it once; what is left of it after an answer stays while that chat is open.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  MemoryPersonalCandidate,
  MemoryRetargetInput,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useState } from "react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { PromoteNotesAnswer, PromoteNotesCard, PromoteNotesFailed } from "./PromoteNotesCard";
import { ABOUT, afterMove, retriable, type PromoteMove } from "./promoteNotesView";
import { useEnterpriseFeed } from "./useEnterpriseFeed";

const retarget = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-to-personal",
  tag: "memory.retarget",
});

export function PromoteNotes({
  threadRef: { environmentId, threadId },
  promote,
  refresh,
}: {
  readonly threadRef: ScopedThreadRef;
  /** From the memory summary: absent where notes cannot move. */
  readonly promote:
    | { readonly offer: boolean; readonly notes: ReadonlyArray<MemoryPersonalCandidate> }
    | undefined;
  readonly refresh: () => void;
}) {
  const company = useEnterpriseFeed()?.workspace.name ?? "this workspace";
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [kept, setKept] = useState(false);
  const [move, setMove] = useState<PromoteMove>();
  const [offered, setOffered] = useState(false);
  const [busy, setBusy] = useState(false);
  const notes = promote?.notes ?? [];
  const offering = promote?.offer === true && notes.length > 0;
  if (offering && !offered) setOffered(true);

  /** The keys that stayed where they were, or undefined when the call itself failed. */
  async function send(input: MemoryRetargetInput) {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, retarget, { environmentId, input });
    setBusy(false);
    refresh();
    if (result._tag === "Success") return result.value.failed;
    toastManager.add({ type: "error", title: "Could not reach this machine's memory. Try again." });
    return undefined;
  }

  async function moveNotes(sent: ReadonlyArray<MemoryPersonalCandidate>) {
    if (busy) return;
    const failed = await send({
      threadId,
      kind: "toPersonal",
      notes: sent.map(({ key, version }) => ({ key, version })),
    });
    if (failed) setMove(afterMove(move, sent, failed));
  }

  async function keep() {
    if (busy) return;
    if (await send({ threadId, kind: "keepHere" })) setKept(true);
  }

  async function undo(current: PromoteMove) {
    if (busy) return;
    const failed = await send({ threadId, kind: "undo", keys: [...current.moved] });
    if (!failed) return;
    if (failed.length) {
      toastManager.add({
        type: "error",
        title:
          failed.length === 1
            ? "1 note changed and stays in Personal."
            : `${failed.length} notes changed and stay in Personal.`,
      });
      setMove({ ...current, moved: failed });
      return;
    }
    // Everything is back, so the card is offered again.
    setMove(undefined);
    setPicked(new Set());
    setOffered(false);
  }

  const content = kept ? (
    <PromoteNotesAnswer answer="kept" moved={0} company={company} onUndo={() => {}} />
  ) : move && (move.moved.length > 0 || move.stayed.length > 0) ? (
    <>
      {move.moved.length > 0 && (
        <PromoteNotesAnswer
          answer="moved"
          moved={move.moved.length}
          company={company}
          onUndo={() => void undo(move)}
        />
      )}
      {move.stayed.length > 0 && (
        <PromoteNotesFailed
          note={move.stayed[0]!.text}
          failed={move.stayed.length}
          tried={move.tried}
          company={company}
          onRetry={() => {
            const again = retriable(move, notes);
            if (again.length) void moveNotes(again);
            else setMove({ ...move, stayed: [] });
          }}
        />
      )}
    </>
  ) : offering ? (
    <PromoteNotesCard
      notes={notes.map((note) => ({ id: note.key, text: note.text, about: ABOUT[note.about] }))}
      picked={new Set(notes.filter((note) => picked.has(note.key)).map((note) => note.key))}
      onToggle={(key) => {
        const next = new Set(picked);
        if (!next.delete(key)) next.add(key);
        setPicked(next);
      }}
      onMove={() => void moveNotes(notes.filter((note) => picked.has(note.key)))}
      onKeep={() => void keep()}
    />
  ) : offered ? (
    <PromoteNotesAnswer answer="nothing" moved={0} company={company} onUndo={() => {}} />
  ) : null;

  return content ? (
    <div className="chat-content-lane flex flex-col gap-2 py-3">{content}</div>
  ) : null;
}

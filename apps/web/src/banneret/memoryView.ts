// Banneret Hub: what a Memory screen shows and does for one orchestrator thread, read from the server.
// Rows carry the workspace store and project they were read from; rows from another place are dropped,
// and a failed read shows nothing. Whether this session is a verified person's comes from the server, never
// from the session's grants.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  TaskLeaseError,
  type MemoryReviewAction,
  type MemoryReviewNote,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useQuietThreadShell } from "../state/entities";
import { useChatRead } from "./chat/client";
import { useMemoryProposalReview } from "./MemoryReview";

const summary = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-summary",
  tag: "memory.summary",
});
const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-list",
  tag: "memory.list",
});
const chatSummary = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-chat-summary",
  tag: "memory.chatSummary",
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
const addNote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-add-note",
  tag: "memory.addNote",
});
const deleteNote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-delete-note",
  tag: "memory.deleteNote",
});
const undoDelete = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-undo-delete",
  tag: "memory.undoDelete",
});

/**
 * Counts memory changes made on this screen. The chat's memory card and the orchestrator panel each read
 * the server on their own, so a change in one has every other one read again.
 */
export const useMemoryChanges = create<{ count: number }>(() => ({ count: 0 }));
export const memoryChanged = () => useMemoryChanges.setState(({ count }) => ({ count: count + 1 }));

const isTaskLeaseError = Schema.is(TaskLeaseError);
const loadFailed = "Could not load memory.";

/** The server's own words when memory is switched off, so the person knows which switch to turn. */
function memoryOffReason(cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause);
  return isTaskLeaseError(error) && error.reason === "feature_unavailable" && error.detail
    ? error.detail
    : undefined;
}

export type NewNote = {
  readonly scope: "project" | "workspace" | "personal";
  readonly text: string;
  readonly kind: "rule" | "fact" | "preference";
  readonly pathGlobs?: readonly string[];
};

export function useMemoryView({ environmentId, threadId }: ScopedThreadRef) {
  const granted = useAtomValue(review.permissionAtom(environmentId));
  const [reads, setReads] = useState(0);
  // The orchestrator may have forwarded or dropped a proposal. Read once when its turn ends,
  // without refreshing at turn start, on streaming updates or for activity in another thread.
  const run = useQuietThreadShell({ environmentId, threadId })?.latestRun;
  const completed = run?.completedAt ? run.runId : null;
  const lastRead = useRef(completed);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triage writes are visible after the orchestrator turn
  useEffect(() => {
    if (completed && completed !== lastRead.current) {
      lastRead.current = completed;
      setReads((n) => n + 1);
    }
  }, [completed]);
  const changes = useMemoryChanges((state) => state.count);
  const revision = reads + changes;
  const refresh = memoryChanged;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- proposals arrive from other chats while this view stays open
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") setReads((n) => n + 1);
    };
    const timer = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const scope = JSON.stringify([environmentId, threadId]);
  const key = JSON.stringify([environmentId, threadId, revision]);
  const counts = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, summary, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success")
      throw new Error((result.cause && memoryOffReason(result.cause)) ?? loadFailed);
    return { scope, data: result.value };
  }, key);
  const rows = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, list, {
      environmentId,
      input: { threadId, pendingOnly: false },
    });
    if (result._tag !== "Success") throw new Error("Could not load notes.");
    return { scope, data: result.value };
  }, key);
  const chat = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, chatSummary, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not load the chat summary.");
    return { scope, data: result.value };
  }, key);
  // useChatRead keeps the previous value during refresh. Never reuse it for another thread.
  const summaryHere = counts.error || counts.value?.scope !== scope ? undefined : counts.value.data;
  const rowsHere = rows.value?.scope === scope ? rows.value.data : undefined;
  const chatHere = chat.value?.scope === scope ? chat.value.data : undefined;
  const place = summaryHere?.place;
  // Only what was read for this workspace and project, and nothing after a failed read.
  const notes: readonly MemoryReviewNote[] =
    rows.error || place === undefined || !Array.isArray(rowsHere)
      ? []
      : rowsHere.filter((note) => note.place === place);
  // This chat's own summary, read-only; shown only when it was read for this place.
  const chatText =
    chat.error || place === undefined || !chatHere || chatHere.place !== place
      ? undefined
      : chatHere.text;
  const person = summaryHere?.person === true;
  const writable = granted && person;
  const apply = async (
    note: Pick<MemoryReviewNote, "key" | "version">,
    action: MemoryReviewAction,
  ) => {
    const result = await runAtomCommand(appAtomRegistry, review, {
      environmentId,
      input: { threadId, key: note.key, version: note.version, action },
    });
    refresh();
    if (result._tag !== "Success") throw new Error("Could not save note.");
  };
  const proposals = useMemoryProposalReview(scope, async (request) => {
    const result = await runAtomCommand(appAtomRegistry, confirm, {
      environmentId,
      input:
        "confirmationId" in request
          ? { threadId, confirmationId: request.confirmationId }
          : {
              threadId,
              notes: request.notes.map(({ key: k, version }) => ({ key: k, version })),
            },
    });
    refresh();
    if (result._tag !== "Success") throw new Error("Proposals changed.");
    return result.value;
  });
  return {
    ref: { environmentId, threadId },
    counts: summaryHere,
    place,
    notes,
    /** This chat's running summary, written by memory; the page shows it and never edits it. */
    chat: chatText,
    error: counts.error ?? rows.error,
    /** Why memory is off here, in the server's words; undefined for any other failure. */
    off: counts.error && counts.error !== loadFailed ? counts.error : undefined,
    writable,
    revision,
    refresh,
    apply,
    proposals,
    /** Change: move a queued proposal to another layer. The server checks it against the sender's boxes. */
    async retarget(note: Pick<MemoryReviewNote, "key" | "version">, scope: NewNote["scope"]) {
      const result = await runAtomCommand(appAtomRegistry, retargetNote, {
        environmentId,
        input: { threadId, key: note.key, version: note.version, scope },
      });
      refresh();
      if (result._tag !== "Success") throw new Error("Could not change the layer.");
    },
    /** Moves a note about the person out of a company workspace. Throws if it stayed. */
    async toPersonal({ key: k, version }: Pick<MemoryReviewNote, "key" | "version">) {
      const result = await runAtomCommand(appAtomRegistry, retargetNote, {
        environmentId,
        input: { threadId, kind: "toPersonal", notes: [{ key: k, version }] },
      });
      refresh();
      if (result._tag !== "Success" || result.value.failed.length)
        throw new Error("Could not move the note.");
    },
    /** Undo of `toPersonal`. Throws if the note stays in Personal. */
    async fromPersonal(k: string) {
      const result = await runAtomCommand(appAtomRegistry, retargetNote, {
        environmentId,
        input: { threadId, kind: "undo", keys: [k] },
      });
      refresh();
      if (result._tag !== "Success" || result.value.failed.length)
        throw new Error("Could not move the note back.");
    },
    async add(note: NewNote) {
      const result = await runAtomCommand(appAtomRegistry, addNote, {
        environmentId,
        input: { threadId, ...note },
      });
      refresh();
      if (result._tag !== "Success") throw new Error("Could not save the note.");
    },
    /** Delete with Undo: returns what Undo needs, or throws if the note changed. */
    async remove(note: Pick<MemoryReviewNote, "key" | "version">) {
      const result = await runAtomCommand(appAtomRegistry, deleteNote, {
        environmentId,
        input: { threadId, key: note.key, version: note.version },
      });
      refresh();
      if (result._tag !== "Success") throw new Error("Could not delete the note.");
      return result.value;
    },
    async undo(undoId: string) {
      const result = await runAtomCommand(appAtomRegistry, undoDelete, {
        environmentId,
        input: { threadId, undoId },
      });
      refresh();
      if (result._tag !== "Success") throw new Error("The undo window ended.");
    },
  };
}
export type MemoryView = ReturnType<typeof useMemoryView>;

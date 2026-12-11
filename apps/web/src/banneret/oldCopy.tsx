// Banneret Hub: T3 hides the copy a move left behind and jumps to where the thread continues. "Show old
// copy" lets a person read it here until they hide it again or reload.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";

import { OldCopyNotice } from "./MoveFollowUps";
import { movedThread, type MovedThread } from "./moveFollowUps.logic";

const useShown = create<{ readonly shown: ReadonlySet<string> }>(() => ({ shown: new Set() }));
const keyOf = (thread: MovedThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.threadId));

const setShown = (thread: MovedThread, on: boolean) =>
  useShown.setState(({ shown }) => {
    const next = new Set(shown);
    if (on) next.add(keyOf(thread));
    else next.delete(keyOf(thread));
    return { shown: next };
  });
export const showOldCopy = (thread: MovedThread) => setShown(thread, true);

type Shell = Pick<EnvironmentThreadShell, "environmentId" | "id" | "handoff">;

/** Whether this is an old copy the person asked to see. */
export function useShownOldCopy(shell: Shell | null | undefined): boolean {
  const key =
    shell?.handoff?.state === "departed"
      ? scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))
      : null;
  return useShown((state) => key !== null && state.shown.has(key));
}

/** Takes the composer's place in a shown old copy; null in every other thread. */
export function useOldCopyNotice(shell: (Shell & { readonly title: string }) | null | undefined) {
  const shown = useShownOldCopy(shell);
  const navigate = useNavigate();
  const moved = shown && shell ? movedThread(shell) : null;
  if (!moved) return null;
  const open = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: moved.to.environmentId, threadId: moved.to.threadId },
    });
  return (
    // Hiding it again lets T3 follow the move, which leaves this copy.
    <OldCopyNotice machine={moved.to.label} onHide={() => setShown(moved, false)} onOpen={open} />
  );
}

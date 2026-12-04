import type { Thread } from "../../types";

/** Banneret Hub: threads whose scratch owner is known (Personal), so the workspace filter shows them. */
export const personalThreads = (threads: ReadonlyArray<Thread>): Thread[] =>
  threads.map((thread) => ({ ...thread, source: { ...thread.source, scratchWorkspaceId: null } }));

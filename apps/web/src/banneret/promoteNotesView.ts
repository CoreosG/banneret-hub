// Banneret Hub: what is left of the "notes about you" card after a move.
import type { MemoryPersonalCandidate } from "@t3tools/contracts";

export const ABOUT = { user: "About you", feedback: "How you like to work" } as const;

export interface PromoteMove {
  /** Keys now in Personal, for Undo. */
  readonly moved: ReadonlyArray<string>;
  /** Notes the last try could not move. */
  readonly stayed: ReadonlyArray<MemoryPersonalCandidate>;
  /** How many the last try sent. */
  readonly tried: number;
}

export function afterMove(
  before: PromoteMove | undefined,
  sent: ReadonlyArray<MemoryPersonalCandidate>,
  failed: ReadonlyArray<string>,
): PromoteMove {
  return {
    moved: [
      ...(before?.moved ?? []),
      ...sent.filter((note) => !failed.includes(note.key)).map((note) => note.key),
    ],
    stayed: sent.filter((note) => failed.includes(note.key)),
    tried: sent.length,
  };
}

/** Try again sends the notes that stayed, as they read now. One that is gone is left out. */
export const retriable = (move: PromoteMove, notes: ReadonlyArray<MemoryPersonalCandidate>) =>
  notes.filter((note) => move.stayed.some((stayed) => stayed.key === note.key));

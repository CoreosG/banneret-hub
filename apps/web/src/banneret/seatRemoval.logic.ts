import type { PoolSeat } from "@t3tools/contracts";

/** A removal the admin says they have run, until the machine stops reporting the seat. */
export interface Removal {
  readonly hostId: string;
  readonly personId: string;
  readonly number: number;
  readonly deleteFiles: boolean;
  /** The machine report the seat was in when they said so. */
  readonly reportedAt: string;
}

export const removalKey = (seat: Pick<PoolSeat, "hostId" | "personId" | "number">) =>
  `${seat.hostId}\n${seat.personId}\n${seat.number}`;

// The person ID goes into a command an administrator pastes into a root shell, so one that a shell or
// the command could read as anything but a name gets no row, and so no command.
const PERSON_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

// The command waits up to two minutes for sandboxes to end, and a host reports every 30 s. Both times
// compared come from the relay's report stamps, so the viewer's clock plays no part.
const STOPPED_AFTER_MS = 3 * 60_000;

const sandboxLine = (count: number) =>
  count === 0 ? "No sandboxes" : `${count} ${count === 1 ? "sandbox" : "sandboxes"} running`;

/** One machine's seats, as its list shows them. */
export function hostSeats(
  seats: ReadonlyArray<PoolSeat>,
  hostId: string,
  waiting: Readonly<Record<string, Removal>>,
) {
  return seats
    .filter((seat) => seat.hostId === hostId && PERSON_ID.test(seat.personId))
    .toSorted((a, b) => a.number - b.number)
    .map((seat) => {
      const removal = waiting[removalKey(seat)];
      const removing = seat.removing || removal !== undefined;
      return {
        seat,
        number: seat.number,
        removing,
        detail: removing ? "Waiting for the machine's next report." : sandboxLine(seat.sandboxes),
        deleteFiles: removal?.deleteFiles ?? false,
        /** Reports kept listing the seat for longer than a removal takes. */
        stopped:
          removal !== undefined &&
          Date.parse(seat.reportedAt) - Date.parse(removal.reportedAt) > STOPPED_AFTER_MS,
      };
    });
}

export const finishedRemovals = (
  seats: ReadonlyArray<PoolSeat>,
  waiting: Readonly<Record<string, Removal>>,
) => {
  const listed = new Set(seats.map(removalKey));
  return Object.values(waiting).filter((removal) => !listed.has(removalKey(removal)));
};

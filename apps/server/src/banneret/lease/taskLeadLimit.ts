// Banneret Hub: the company's `leases.maxPerPerson`, the most tasks one person may hold at once across all
// their machines. The relay's boards say what they hold. Without the setting nothing here reads or refuses.
import { TaskLeaseError, type TaskLeaseRef } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type * as BanneretEnrolment from "../relay/Enrolment.ts";
import {
  boardHeadKeys,
  linkTracker,
  makeSnapshotReader,
  reshapeBoards,
} from "../relay/Snapshot.ts";
import type { WorkflowDocument } from "../relay/WorkflowDocument.ts";

type Enrolment = (typeof BanneretEnrolment.BanneretEnrolment)["Service"];

/** How long a claim made here counts before the relay's boards are trusted to show it. */
const UNSEEN_MS = 10 * 60_000;

// Claims this server wrote that the boards may not show yet, with when each stops counting on its own.
const unseen = new WeakMap<Enrolment, Map<string, number>>();

const taskKey = (ref: { tracker: string; host: string; scope: string; key: string }) =>
  [linkTracker(ref.tracker), ref.host, ref.scope, ref.key].join(" ").toLowerCase();

const claimKey = (ref: TaskLeaseRef) => `${ref.relayOrigin} ${taskKey(ref)}`;

const unread = (limit: number) =>
  new TaskLeaseError({
    reason: "unavailable",
    detail: `The tasks you hold could not be read, so the limit of ${limit} cannot be checked. Try again.`,
  });

/** The tasks the boards show this person holding or about to take over. */
const heldTasks = Effect.fn("TaskLeadLimit.heldTasks")(function* (
  enrolment: Enrolment,
  relayOrigin: string,
  limit: number,
) {
  const relay = yield* enrolment.relay(relayOrigin);
  const login = (yield* enrolment.status(relayOrigin)).me?.login.toLowerCase();
  if (!relay || !login) return yield* unread(limit);
  const { files } = yield* makeSnapshotReader(relay.signedGet)
    .read(boardHeadKeys)
    .pipe(Effect.mapError(() => unread(limit)));
  const boards = reshapeBoards(files.boards, files)?.boards;
  if (!boards || boards.some((entry) => entry.board === null)) return yield* unread(limit);
  return new Set(
    boards
      .flatMap((entry) => entry.board?.cards ?? [])
      .filter(
        ({ lease }) =>
          lease?.holder.login.toLowerCase() === login ||
          lease?.takeover?.by.toLowerCase() === login,
      )
      .map(({ task }) => taskKey(task.ref)),
  );
});

/**
 * Refuses a new claim that would put the person over the company's limit, and otherwise counts it from
 * now. A task they already hold is never refused.
 */
export const reserveTaskLead = Effect.fn("TaskLeadLimit.reserve")(function* (
  enrolment: Enrolment,
  document: WorkflowDocument | null,
  ref: TaskLeaseRef,
) {
  const limit = document?.maxLeasesPerPerson;
  if (limit === undefined) return;
  const held = yield* heldTasks(enrolment, ref.relayOrigin, limit);
  const now = yield* Clock.currentTimeMillis;
  // Counting and adding share one synchronous step, so two takes cannot both use the last place.
  const count = yield* Effect.sync(() => {
    const claims = unseen.get(enrolment) ?? new Map<string, number>();
    unseen.set(enrolment, claims);
    const mine = new Set(held);
    const prefix = `${ref.relayOrigin} `;
    for (const [key, until] of claims) {
      if (until <= now) claims.delete(key);
      else if (key.startsWith(prefix)) mine.add(key.slice(prefix.length));
    }
    if (!mine.has(taskKey(ref)) && mine.size >= limit) return mine.size;
    claims.set(claimKey(ref), now + UNSEEN_MS);
    return undefined;
  });
  if (count !== undefined)
    return yield* new TaskLeaseError({
      reason: "refused",
      detail: `You hold ${count} ${count === 1 ? "task" : "tasks"} and the limit here is ${limit}. Release one first.`,
    });
});

/** Stops counting a claim made here: it did not stand, or it was released. */
export const forgetTaskLead = (enrolment: Enrolment, ref: TaskLeaseRef) =>
  Effect.sync(() => {
    unseen.get(enrolment)?.delete(claimKey(ref));
  });

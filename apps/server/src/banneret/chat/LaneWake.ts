// Banneret Hub: waking a thread from a message in the agent lane. The decision is kept apart from the
// thread store so each rule has a test. A lane wake is relay-originated, never a person's own turn:
//   - its message id carries `chat-lane:`, which `personStartedTurn` reads, and it is sent as the agent's
//     (createdBy "agent") even when the owner wrote the message, so it never counts as person-started
//     and gets no automatic approval;
//   - it is never held in the pause store: a held row would keep the owner's brief on disk beside the
//     queue. Paused or guarded, it simply stays pending at the relay and comes again.
import type { ChatDelivery } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { laneDeliveryText, laneNonce } from "./LaneText.ts";

export const laneWakeKey = (origin: string, handle: string, id: string) =>
  "chat-lane:" + [origin, handle, id].map(encodeURIComponent).join(":");

/** A thread message the Hub made from a lane delivery. */
export const isLaneWake = (messageId: string) => messageId.startsWith("chat-lane:");

export type LaneWakeOutcome =
  /** The turn is queued (or already was): consume the delivery. */
  | "sent"
  /** Not now: flag off, paused, guarded or feature off. The delivery stays pending. */
  | "waiting"
  /** The agent is no longer in this workspace: the delivery is refused. */
  | "refused";

export interface LaneWakeSeams<E = never, D = never> {
  /** The relay still offers the lane. */
  readonly agentLane: Effect.Effect<boolean>;
  /**
   * Where the thread works now (its current workspace's relay), read at the moment of sending. A failed
   * read means "do not know": the delivery waits. `null` (a solo workspace), nothing or another relay
   * means the agent is no longer here.
   */
  readonly destination: Effect.Effect<string | null | undefined, D>;
  readonly featureEnabled: Effect.Effect<boolean>;
  /** The usage guard holds new turns on the thread's model. */
  readonly guarded: Effect.Effect<boolean>;
  readonly brief: Effect.Effect<string | undefined>;
  readonly hasReceipt: (key: string) => Effect.Effect<boolean>;
  readonly send: (turn: {
    readonly key: string;
    readonly text: string;
    readonly createdBy: "agent";
  }) => Effect.Effect<void, E>;
}

export const wakeFromLane = Effect.fn("Chat.wakeFromLane")(function* <E, D>(
  d: ChatDelivery,
  relayOrigin: string,
  seams: LaneWakeSeams<E, D>,
) {
  if (!(yield* seams.agentLane)) return "waiting" as const;
  const destination = yield* Effect.result(seams.destination);
  if (destination._tag === "Failure") return "waiting" as const;
  if (destination.success !== relayOrigin) return "refused" as const;
  if (!(yield* seams.featureEnabled) || (yield* seams.guarded)) return "waiting" as const;
  const key = laneWakeKey(relayOrigin, d.handleId, d.id);
  if (!(yield* seams.hasReceipt(key))) {
    // The brief is read last, only for a turn that is about to start.
    const brief = yield* seams.brief;
    yield* seams.send({
      key,
      text: laneDeliveryText(d, brief, laneNonce()),
      createdBy: "agent",
    });
  }
  return "sent" as const;
});

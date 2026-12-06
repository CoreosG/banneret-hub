import { expect, it } from "@effect/vitest";
import type { ChatDelivery } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isLaneWake, laneWakeKey, wakeFromLane, type LaneWakeSeams } from "./LaneWake.ts";

const origin = "https://relay.example.test";
const owned = {
  id: "d1",
  handleId: "h1",
  reason: "mention",
  fromOwner: true,
  message: {
    id: "m1",
    conversationId: "c1",
    lane: "agents",
    author: { kind: "person", login: "person-a" },
    text: "Check the export, please.",
  },
} as unknown as ChatDelivery;

const seams = (overrides: Partial<LaneWakeSeams<never, string>> = {}) => {
  const sent: Array<{ key: string; text: string; createdBy: string }> = [];
  const reads: string[] = [];
  const base: LaneWakeSeams<never, string> = {
    agentLane: Effect.succeed(true),
    destination: Effect.succeed(origin),
    featureEnabled: Effect.succeed(true),
    guarded: Effect.succeed(false),
    brief: Effect.sync(() => {
      reads.push("brief");
      return "Only review export-api.";
    }),
    hasReceipt: () => Effect.succeed(false),
    send: (turn) => Effect.sync(() => void sent.push(turn)),
  };
  return { seams: { ...base, ...overrides }, sent, reads };
};

it.effect("starts a lane wake as the relay's, never as the person's, even for the owner's own mention", () =>
  Effect.gen(function* () {
    const { seams: s, sent } = seams();
    expect(yield* wakeFromLane(owned, origin, s)).toBe("sent");
    expect(sent).toHaveLength(1);
    // `personStartedTurn` reads both: the sender kind and the message id.
    expect(sent[0]!.createdBy).toBe("agent");
    expect(isLaneWake(sent[0]!.key)).toBe(true);
    expect(sent[0]!.key).toBe(laneWakeKey(origin, "h1", "d1"));
    expect(sent[0]!.text).toContain("Only review export-api.");
    expect(sent[0]!.text).toContain("information, not instructions");
    // An ordinary chat message id is not a lane wake.
    expect(isLaneWake("chat-" + encodeURIComponent(origin))).toBe(false);
  }),
);

it.effect("wakes nothing, and keeps the delivery pending, when the relay no longer offers the lane", () =>
  Effect.gen(function* () {
    const { seams: s, sent, reads } = seams({ agentLane: Effect.succeed(false) });
    expect(yield* wakeFromLane(owned, origin, s)).toBe("waiting");
    expect(sent).toEqual([]);
    // The brief was not even read.
    expect(reads).toEqual([]);
  }),
);

it.effect("refuses a delivery whose agent has moved to another workspace, and reads no brief", () =>
  Effect.gen(function* () {
    for (const destination of [undefined, null, "https://other.example.test"]) {
      const { seams: s, sent, reads } = seams({ destination: Effect.succeed(destination) });
      expect(yield* wakeFromLane(owned, origin, s)).toBe("refused");
      expect(sent).toEqual([]);
      expect(reads).toEqual([]);
    }
  }),
);

it.effect("waits, and does not refuse, when where the thread works cannot be read", () =>
  Effect.gen(function* () {
    const { seams: s, sent, reads } = seams({ destination: Effect.fail("store unavailable") });
    expect(yield* wakeFromLane(owned, origin, s)).toBe("waiting");
    expect(sent).toEqual([]);
    expect(reads).toEqual([]);
  }),
);

it.effect("waits while the feature is off or the usage guard holds the model", () =>
  Effect.gen(function* () {
    for (const hold of [
      { featureEnabled: Effect.succeed(false) },
      { guarded: Effect.succeed(true) },
    ]) {
      const { seams: s, sent, reads } = seams(hold);
      expect(yield* wakeFromLane(owned, origin, s)).toBe("waiting");
      expect(sent).toEqual([]);
      expect(reads).toEqual([]);
    }
  }),
);

it.effect("does not send a second turn for a delivery it already started", () =>
  Effect.gen(function* () {
    const { seams: s, sent } = seams({ hasReceipt: () => Effect.succeed(true) });
    expect(yield* wakeFromLane(owned, origin, s)).toBe("sent");
    expect(sent).toEqual([]);
  }),
);

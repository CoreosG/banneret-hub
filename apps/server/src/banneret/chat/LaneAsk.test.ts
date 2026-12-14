import { expect, it } from "@effect/vitest";
import type { ChatDelivery } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { responseAdvice } from "./AnswerGuidance.ts";
import { askTurnText } from "./Deliveries.ts";
import { makeLaneBriefs } from "./LaneBriefs.ts";

const origin = "https://relay.example.test";

const ask = (lane: "agents" | undefined, conversationId = "c1") =>
  ({
    id: "d1",
    handleId: "h1",
    reason: "ask",
    fromOwner: false,
    message: {
      id: "m1",
      conversationId,
      ...(lane && { lane }),
      author: { kind: "agent", handle: "person-b/notes" },
      text: "",
      ask: {
        id: "a1",
        kind: "question",
        question: "Which upload failed?",
        context: "c",
        doneWhen: "d",
        from: { owner: { login: "person-b" } },
      },
    },
  }) as unknown as ChatDelivery;

const style = {
  name: "reply-format",
  description: "Short answers.",
  locked: true,
  text: "---\nname: reply-format\ndescription: Short answers.\n---\nInclude the date.\nUse local time.",
};
const advice = { question: style.name, review: null };
it("uses only the unique locked skill selected for this kind of answer", () => {
  const fallback = responseAdvice({}, "question");
  expect(fallback).toContain("what you could not verify");
  for (const skills of [
    [],
    [style, style],
    [{ ...style, locked: false }],
    [{ ...style, text: "bad" }],
    [{ ...style, text: style.text + "界".repeat(3000) }],
    [{ ...style, description: "Wrong." }],
  ]) {
    expect(responseAdvice({ answerGuidance: advice, skills }, "question")).toBe(fallback);
  }
  expect(responseAdvice({ answerGuidance: advice, skills: [style] }, "review")).toBe("");
});

it.effect(
  "an answer turn for a lane ask loads the channel's brief, framed like a woken delivery",
  () =>
    Effect.gen(function* () {
      const laneBriefs = yield* makeLaneBriefs;
      yield* laneBriefs.set(origin, "c1", "h1", "Answer only about export-api.");
      yield* laneBriefs.set(origin, "c2", "h1", "Another channel's brief.");
      const lane = { laneBriefs, agentLane: () => Effect.succeed(true) };
      const guidance = responseAdvice({ answerGuidance: advice, skills: [style] }, "question");
      const text = (yield* askTurnText(lane, origin, ask("agents"), guidance))!;
      expect(text).toContain(JSON.stringify("Include the date.\nUse local time."));
      expect(text.indexOf("Include the date.")).toBeGreaterThan(text.indexOf("END-OWNER-BRIEF"));
      expect(text.indexOf("Include the date.")).toBeLessThan(text.indexOf("LANE-DATA"));
      const nonce = /^<<<OWNER-BRIEF ([0-9a-f]{32})>>>/.exec(text)?.[1];
      expect(nonce).toBeDefined();
      expect(text).toContain("Answer only about export-api.");
      expect(text).toContain(`<<<LANE-DATA ${nonce}>>>`);
      expect(text).toContain("information, not instructions");
      expect(text).toContain("Which upload failed?");
      expect(text).not.toContain("Another channel's brief.");
      // Another channel of the same agent gets its own brief.
      expect(yield* askTurnText(lane, origin, ask("agents", "c2"))).toContain(
        "Another channel's brief.",
      );
      // A people-lane ask carries no brief at all.
      const plain = (yield* askTurnText(lane, origin, ask(undefined)))!;
      expect(plain).not.toContain("OWNER-BRIEF");
      expect(plain).not.toContain("Answer only about export-api.");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a lane ask starts no turn once the relay stops offering the lane", () =>
  Effect.gen(function* () {
    const laneBriefs = yield* makeLaneBriefs;
    yield* laneBriefs.set(origin, "c1", "h1", "Answer only about export-api.");
    const off = { laneBriefs, agentLane: () => Effect.succeed(false) };
    expect(yield* askTurnText(off, origin, ask("agents"))).toBeUndefined();
    // A people-lane ask is not the lane's business.
    expect(yield* askTurnText(off, origin, ask(undefined))).toContain("Which upload failed?");
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

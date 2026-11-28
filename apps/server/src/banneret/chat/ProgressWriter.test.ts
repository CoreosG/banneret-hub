import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { fitProgressSteps, makeProgressWriter } from "./ProgressWriter.ts";

type State = "working" | "done";

/** A relay that records each write as `<target> <text>` and creates the message `m_<n>`. */
const recording = () => {
  const sent: string[] = [];
  let refuse = false;
  const send = (target: string, update: { readonly text: string }) =>
    Effect.suspend(() => {
      if (refuse) return Effect.fail("refused");
      sent.push(`${target} ${update.text}`);
      return Effect.succeed({ id: target.startsWith("m_") ? target : "m_" + sent.length });
    });
  return {
    sent,
    send,
    refuse: (value: boolean) => {
      refuse = value;
    },
  };
};

const setup = Effect.gen(function* () {
  const relay = recording();
  const write = yield* makeProgressWriter<string>();
  const put = (text: string, state: State = "working", target = "root", writer = "agent") =>
    write(writer, target, { text, state }, relay.send);
  return { relay, put };
});

it.effect("sends the first edit at once, then only the newest one in each 2-second window", () =>
  Effect.gen(function* () {
    const { relay, put } = yield* setup;
    expect(yield* put("one")).toBe("m_1");
    expect(yield* put("two")).toBe("m_1");
    // The message's own id names the same window as the thread.
    expect(yield* put("three", "working", "m_1")).toBe("m_1");
    expect(relay.sent).toEqual(["root one"]);
    yield* TestClock.adjust("1999 millis");
    expect(relay.sent).toEqual(["root one"]);
    yield* TestClock.adjust("1 millis");
    // To the message id: a closed message refuses it, and no new one appears.
    expect(relay.sent).toEqual(["root one", "m_1 three"]);
    expect(yield* put("four")).toBe("m_1");
    expect(relay.sent).toHaveLength(2);
    yield* TestClock.adjust("2 seconds");
    expect(relay.sent.at(-1)).toBe("m_1 four");
    // An empty window closes, and the next edit goes at once.
    yield* TestClock.adjust("2 seconds");
    yield* put("five");
    expect(relay.sent.at(-1)).toBe("root five");
  }),
);

it.effect("sends a final state at once and drops the edit it was holding", () =>
  Effect.gen(function* () {
    const { relay, put } = yield* setup;
    yield* put("one");
    yield* put("held");
    yield* put("finished", "done");
    expect(relay.sent).toEqual(["root one", "root finished"]);
    yield* TestClock.adjust("10 seconds");
    expect(relay.sent).toHaveLength(2);
    // The next run starts a window of its own, which the old one's timer does not end early.
    yield* put("again");
    yield* put("later");
    yield* TestClock.adjust("2 seconds");
    expect(relay.sent.slice(2)).toEqual(["root again", "m_3 later"]);
  }),
);

it.effect("keeps one window for each agent and message", () =>
  Effect.gen(function* () {
    const { relay, put } = yield* setup;
    yield* put("mine");
    yield* put("other thread", "working", "second");
    yield* put("theirs", "working", "root", "peer");
    expect(relay.sent).toEqual(["root mine", "second other thread", "root theirs"]);
  }),
);

it.effect("gives a refusal to the agent, and drops a held edit the relay refuses", () =>
  Effect.gen(function* () {
    const { relay, put } = yield* setup;
    relay.refuse(true);
    expect(yield* put("one").pipe(Effect.flip)).toBe("refused");
    relay.refuse(false);
    yield* put("two");
    yield* put("held");
    relay.refuse(true);
    yield* TestClock.adjust("2 seconds");
    relay.refuse(false);
    // No window is left behind: the next edit goes at once.
    yield* put("three");
    expect(relay.sent).toEqual(["root two", "root three"]);
  }),
);

it("cuts only what it must to fit steps in 4 KiB", () => {
  const size = (steps: ReturnType<typeof fitProgressSteps>) =>
    new TextEncoder().encode(JSON.stringify(steps)).length;
  const short = [{ title: "Read the log", state: "done" }];
  expect(fitProgressSteps(short)).toEqual(short);
  const long = fitProgressSteps([
    ...short,
    ...Array.from({ length: 12 }, () => ({ title: "🙂\u2028".repeat(900), state: "working" })),
  ]);
  expect(long).toHaveLength(12);
  expect(long[0]).toEqual(short[0]);
  expect(size(long)).toBeLessThanOrEqual(4096);
  expect(size(long)).toBeGreaterThan(4000);
  expect(long[1]!.title.endsWith("…")).toBe(true);
  expect(long[1]!.title.isWellFormed()).toBe(true);
  expect(JSON.stringify(long)).not.toContain("\u2028");
  expect(size(fitProgressSteps([{ title: "x", state: "y".repeat(9000) }]))).toBeLessThanOrEqual(
    4096,
  );
});

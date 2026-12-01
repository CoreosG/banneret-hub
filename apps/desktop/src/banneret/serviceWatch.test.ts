import { assert, describe, it } from "@effect/vitest";

import * as ServiceWatch from "./serviceWatch.ts";

type Tag = ServiceWatch.HomeObservation<string>["_tag"];

/** One observation each poll interval, starting at `from` milliseconds. */
const run = (
  observations: ReadonlyArray<Tag>,
  start: ServiceWatch.Watch = ServiceWatch.connected,
  from = 0,
) => {
  let watch = start;
  let now = from;
  const actions: Array<ServiceWatch.WatchAction> = [];
  /** When the choices were offered. */
  const offers: Array<number> = [];
  for (const tag of observations) {
    const step = ServiceWatch.observe(
      watch,
      tag === "Answering" ? { _tag: tag, target: "t" } : { _tag: tag },
      now,
    );
    watch = step.watch;
    actions.push(step.action);
    if (step.action === "offer") offers.push(now);
    now += ServiceWatch.WATCH_POLL_MS;
  }
  return { watch, actions, offers, now };
};

const many = <T>(count: number, value: T) => Array.from({ length: count }, () => value);
const seconds = (ms: number) => ms / ServiceWatch.WATCH_POLL_MS;
/** The first poll is free, so the offer comes this long after it. */
const offerAfter = ServiceWatch.FREE_POLLS_BEFORE_OFFER * ServiceWatch.WATCH_POLL_MS;

describe("serviceWatch", () => {
  it("disconnects once and reconnects once", () => {
    assert.deepEqual(run(["Answering", "Free", "Free", "Answering", "Answering"]).actions, [
      "none",
      "disconnect",
      "none",
      "connect",
      "none",
    ]);
  });

  it("offers within 10 s of the home becoming free, counting the poll that notices", () => {
    const { offers } = run(many(30, "Free"));
    assert.deepEqual(offers, [offerAfter]);
    // The home may have been free for up to one interval before the first poll saw it.
    assert.isAtMost(offers[0]! + ServiceWatch.WATCH_POLL_MS, 10_000);
    // Longer than the 5 s a service manager waits before it starts a service again.
    assert.isAbove(offerAfter, 5_000);
  });

  it("asks again after the wait, and not before", () => {
    const { offers } = run(many(seconds(ServiceWatch.KEEP_WAITING_MS) + 20, "Free"));
    assert.deepEqual(offers, [offerAfter, offerAfter + ServiceWatch.KEEP_WAITING_MS]);
  });

  it("offers nothing while a server holds the home, then offers once it has been free", () => {
    const held = run(many(100, "Held"));
    assert.deepEqual(held.offers, []);
    const free = run(many(30, "Free"), held.watch, held.now);
    assert.deepEqual(free.offers, [held.now + offerAfter]);
  });

  it("starts counting again whenever a server takes the home", () => {
    const gap = many(ServiceWatch.FREE_POLLS_BEFORE_OFFER, "Free" as Tag);
    assert.deepEqual(run([...gap, "Held", ...gap, "Held", ...gap]).offers, []);
  });

  it("waits longer after Start the service, and longest after Keep waiting", () => {
    for (const [choice, wait] of [
      ["start-service", ServiceWatch.AFTER_START_MS],
      ["keep-waiting", ServiceWatch.KEEP_WAITING_MS],
    ] as const) {
      const offered = run(many(ServiceWatch.FREE_POLLS_BEFORE_OFFER + 1, "Free"));
      assert.equal(offered.offers.length, 1);
      const after = ServiceWatch.afterChoice(offered.watch, choice, offered.now);
      const next = run(many(seconds(wait) + 20, "Free"), after, offered.now);
      assert.equal(next.offers[0], offered.now + wait);
    }
  });

  it("forgets the wait once a server came back", () => {
    const offered = run(many(ServiceWatch.FREE_POLLS_BEFORE_OFFER + 1, "Free"));
    const waiting = ServiceWatch.afterChoice(offered.watch, "keep-waiting", offered.now);
    const back = run(["Answering"], waiting, offered.now);
    const again = run(many(30, "Free"), back.watch, back.now);
    assert.deepEqual(again.offers, [back.now + offerAfter]);
  });

  it("does not offer on a clock jump while the home was free for fewer polls", () => {
    // The computer slept: the next poll's clock is far ahead, but few polls found the home free.
    const first = run(["Free"]);
    const woke = ServiceWatch.observe(first.watch, { _tag: "Free" }, 10 * 3_600_000);
    assert.equal(woke.action, "none");
    const polls = run(
      many(ServiceWatch.FREE_POLLS_BEFORE_OFFER - 2, "Free"),
      woke.watch,
      10 * 3_600_000 + 1_000,
    );
    assert.deepEqual(polls.offers, []);
    assert.deepEqual(run(["Free"], polls.watch, polls.now).offers, [polls.now]);
  });

  it("keeps a server that came back connected, whatever was chosen", () => {
    assert.deepEqual(
      ServiceWatch.afterChoice(ServiceWatch.connected, "start-service", 0),
      ServiceWatch.connected,
    );
  });
});

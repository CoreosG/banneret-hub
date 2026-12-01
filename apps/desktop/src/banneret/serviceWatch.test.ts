import { assert, describe, it } from "@effect/vitest";

import * as ServiceWatch from "./serviceWatch.ts";

const run = (
  observations: ReadonlyArray<ServiceWatch.HomeObservation<string>["_tag"]>,
  start: ServiceWatch.Watch = ServiceWatch.connected,
) => {
  let watch = start;
  const actions: Array<ServiceWatch.WatchAction> = [];
  for (const tag of observations) {
    const step = ServiceWatch.observe(
      watch,
      tag === "Answering" ? { _tag: tag, target: "t" } : { _tag: tag },
    );
    watch = step.watch;
    actions.push(step.action);
  }
  return { watch, actions };
};

const many = <T>(count: number, value: T) => Array.from({ length: count }, () => value);
const offers = (actions: ReadonlyArray<ServiceWatch.WatchAction>) =>
  actions.filter((action) => action === "offer").length;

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

  it("offers the choices only after the grace, and again after the wait", () => {
    const first = run(many(ServiceWatch.FIRST_OFFER_POLLS, "Free"));
    assert.equal(offers(first.actions), 0);
    const offered = run(["Free"], first.watch);
    assert.deepEqual(offered.actions, ["offer"]);
    const waiting = run(many(ServiceWatch.KEEP_WAITING_POLLS - 1, "Free"), offered.watch);
    assert.equal(offers(waiting.actions), 0);
    assert.deepEqual(run(["Free"], waiting.watch).actions, ["offer"]);
  });

  it("offers nothing while a server holds the home, then offers when it lets go", () => {
    const held = run(many(100, "Held"));
    assert.equal(offers(held.actions), 0);
    assert.deepEqual(run(["Free"], held.watch).actions, ["offer"]);
  });

  it("waits longer after Start the service, and longest after Keep waiting", () => {
    for (const [choice, polls] of [
      ["start-service", ServiceWatch.AFTER_START_POLLS],
      ["keep-waiting", ServiceWatch.KEEP_WAITING_POLLS],
    ] as const) {
      const after = ServiceWatch.afterChoice(run(["Free"]).watch, choice);
      assert.equal(offers(run(many(polls - 1, "Free"), after).actions), 0);
      assert.equal(offers(run(many(polls, "Free"), after).actions), 1);
    }
  });

  it("keeps a server that came back connected, whatever was chosen", () => {
    assert.deepEqual(
      ServiceWatch.afterChoice(ServiceWatch.connected, "start-service"),
      ServiceWatch.connected,
    );
  });
});

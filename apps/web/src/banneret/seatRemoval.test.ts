import type { PoolSeat } from "@t3tools/contracts";
import { beforeEach, expect, it } from "vite-plus/test";

import { hostSeats } from "./seatRemoval.logic";
import {
  forgetRemovedSeats,
  settleSeatRemovals,
  startSeatRemoval,
  useSeatRemovals,
} from "./seatRemovalStore";

const seat = (number: number, over: Partial<PoolSeat> = {}): PoolSeat => ({
  hostId: "build",
  personId: `p_${number}`,
  number,
  sandboxes: 0,
  removing: false,
  reportedAt: "2030-01-01T00:00:00Z",
  ...over,
});
const relay = "relay";
const run = (target: PoolSeat) =>
  startSeatRemoval(relay, {
    hostId: target.hostId,
    personId: target.personId,
    number: target.number,
    deleteFiles: false,
    reportedAt: target.reportedAt,
  });
const waiting = () => useSeatRemovals.getState()[relay]?.waiting ?? {};

beforeEach(() => useSeatRemovals.setState({}, true));

it("lists one machine's seats in order, with what runs on each", () => {
  const rows = hostSeats(
    [seat(4, { sandboxes: 1 }), seat(2, { sandboxes: 2 }), seat(3), seat(1, { hostId: "other" })],
    "build",
    {},
  );
  expect(rows.map((row) => [row.number, row.detail])).toEqual([
    [2, "2 sandboxes running"],
    [3, "No sandboxes"],
    [4, "1 sandbox running"],
  ]);
});

it.each(["--purge", "-x", "a b", "a;reboot", "$(id)", "a\nb", ""])(
  "offers no command for a person ID a shell could misread: %j",
  (personId) => {
    expect(hostSeats([seat(1, { personId })], "build", {})).toEqual([]);
  },
);

it("waits through the reports a removal takes before saying it stopped", () => {
  const four = seat(4);
  run(four);
  const row = (report: PoolSeat) => {
    settleSeatRemovals(relay, [report]);
    return hostSeats([report], "build", waiting())[0];
  };
  expect(row(four)).toMatchObject({
    removing: true,
    stopped: false,
    detail: "Waiting for the machine's next report.",
  });
  // The command waits two minutes for sandboxes, so a few more reports are normal.
  expect(row(seat(4, { removing: true, reportedAt: "2030-01-01T00:02:30Z" }))).toMatchObject({
    stopped: false,
  });
  expect(row(seat(4, { removing: true, reportedAt: "2030-01-01T00:03:30Z" }))).toMatchObject({
    stopped: true,
  });
});

it("shows a removal the machine reports even when this window did not start it", () => {
  expect(hostSeats([seat(4, { removing: true })], "build", {})[0]).toMatchObject({
    removing: true,
    stopped: false,
    deleteFiles: false,
  });
});

it("calls a seat removed once no machine reports it", () => {
  run(seat(4));
  settleSeatRemovals(relay, undefined);
  expect(Object.keys(waiting())).toHaveLength(1);
  settleSeatRemovals(relay, [seat(2)]);
  expect(useSeatRemovals.getState()[relay]).toMatchObject({
    waiting: {},
    removed: [{ number: 4 }],
  });
  forgetRemovedSeats(relay);
  expect(useSeatRemovals.getState()[relay]?.removed).toEqual([]);
});

it("does not take the person's next seat for the one being removed", () => {
  run(seat(4));
  const next = seat(5, { personId: "p_4" });
  settleSeatRemovals(relay, [next]);
  expect(hostSeats([next], "build", waiting())[0]).toMatchObject({ removing: false });
});

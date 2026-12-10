import * as DateTime from "effect/DateTime";
import { foldLease } from "./leaseProtocol.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  clockState,
  leaseClock,
  leaseTakeoverPolicy,
  readLeaseClockPolicy,
} from "./leaseClocks.ts";

const person = {
  staleDays: 3,
  expiryDays: 7,
  weekdays: [1, 2, 3, 4, 5],
  timeZone: "America/New_York",
};
const policy = {
  person,
  agent: { heartbeatSeconds: 300, staleSeconds: 1200, expirySeconds: 7200 },
  objectionSeconds: 86400,
};
const ms = Date.parse;

describe("board lease clocks", () => {
  it("counts working dates in the relay timezone across a weekend and daylight saving change", () => {
    const signal = ms("2026-03-06T23:00:00Z");
    const deadline = leaseClock(policy)("person", signal);
    expect(clockState(ms("2026-03-09T13:00:00Z"), deadline)).toBe("active");
    expect(deadline).toEqual({
      staleAt: ms("2026-03-11T22:00:00Z"),
      expiresAt: ms("2026-03-17T22:00:00Z"),
    });
    expect(clockState(ms("2026-03-11T22:00:00Z"), deadline)).toBe("stale");
    const utc = leaseClock({ ...policy, person: { ...person, timeZone: "UTC" } });
    expect(utc("person", signal)?.staleAt).toBe(ms("2026-03-11T23:00:00Z"));
  });

  it("uses the relay's working weekdays and elapsed time for agents", () => {
    const clock = leaseClock({ ...policy, person: { ...person, weekdays: [2, 4, 7] } });
    const signal = ms("2026-03-06T23:00:00Z");
    expect(clock("person", signal)?.staleAt).toBe(ms("2026-03-12T22:00:00Z"));
    expect(clockState(signal + 21 * 60_000, clock("agent", signal))).toBe("stale");
    expect(clockState(signal + 121 * 60_000, clock("agent", signal))).toBe("expired");
  });

  it.each([
    {
      season: "spring gap",
      signal: "2026-03-01T07:30:00.000Z",
      staleAt: "2026-03-08T07:30:00.000Z",
      expiresAt: "2026-03-15T06:30:00.000Z",
      deadline: "2026-03-08T08:30:00.000Z",
      objection: "2026-03-08T08:29:59.999Z",
    },
    {
      season: "autumn overlap",
      signal: "2026-10-25T05:30:00.000Z",
      staleAt: "2026-11-01T05:30:00.000Z",
      expiresAt: "2026-11-08T06:30:00.000Z",
      deadline: "2026-11-01T06:30:00.000Z",
      objection: "2026-11-01T06:29:59.999Z",
    },
  ])("counts a Sunday in the $season and accepts a last-millisecond objection", (entry) => {
    const sunday = {
      person: { ...person, staleDays: 1, expiryDays: 2, weekdays: [7] },
      objectionSeconds: 3600,
    };
    expect(leaseClock(sunday)("person", ms(entry.signal))).toEqual({
      staleAt: ms(entry.staleAt),
      expiresAt: ms(entry.expiresAt),
    });
    const input = {
      comments: [
        {
          id: "1",
          author: "holder",
          createdAt: entry.signal,
          updatedAt: entry.signal,
          body: "claim: holder/person",
        },
        {
          id: "2",
          author: "requester",
          createdAt: entry.staleAt,
          updatedAt: entry.staleAt,
          body: "takeover: requester/person",
          takeoverAttestation: {
            commentId: "2",
            acceptedAt: entry.staleAt,
            deadline: entry.deadline,
            policy: sunday,
          },
        },
      ],
      assignees: ["holder"],
      labels: ["claimed"],
      founders: [],
      now: entry.objection,
    };
    expect(foldLease(input).takeover?.deadline).toBe(entry.deadline);
    const objected = foldLease({
      ...input,
      now: entry.deadline,
      comments: [
        ...input.comments,
        {
          id: "3",
          author: "holder",
          createdAt: entry.objection,
          updatedAt: entry.objection,
          body: "I am here.",
        },
      ],
    });
    expect(objected.lease?.holder).toBe("holder");
    expect(objected.takeover).toBeUndefined();
    expect(objected.takeoverEvents?.at(-1)).toMatchObject({
      kind: "takeover_objection",
      at: entry.objection,
    });
  });

  it("disables ageing for missing pairs and refuses invalid or unadvertised policies", () => {
    const off = { objectionSeconds: 3600 };
    expect(clockState(1, leaseClock(off)("person", 0))).toBe("active");
    const section = { kind: "board", params: { leaseTakeover: off } };
    expect(leaseTakeoverPolicy({ sections: [section] })).toBeUndefined();
    expect(leaseTakeoverPolicy({ sections: [{ ...section, flags: ["lease_takeover"] }] })).toEqual(
      off,
    );
    expect(readLeaseClockPolicy({ ...policy, objectionSeconds: 0 })).toBeUndefined();
    expect(
      readLeaseClockPolicy({ ...policy, person: { ...person, timeZone: "Nowhere" } }),
    ).toBeUndefined();
    expect(
      readLeaseClockPolicy({ ...policy, person: { ...person, weekdays: [] } }),
    ).toBeUndefined();
  });
});

describe("takeover of an agent claim", () => {
  const notice = (at: string) => ({
    comments: [
      {
        id: "1",
        author: "holder",
        createdAt: "2026-03-10T10:00:00Z",
        updatedAt: "2026-03-10T10:00:00Z",
        body: "claim: holder/codex-1a2b",
      },
      {
        id: "2",
        author: "taker",
        createdAt: at,
        updatedAt: at,
        body: "takeover: taker/person",
        takeoverAttestation: {
          commentId: "2",
          acceptedAt: at,
          deadline: DateTime.formatIso(DateTime.makeUnsafe(ms(at) + 86_400_000)),
          policy,
        },
      },
    ],
    assignees: ["holder"],
    labels: ["claimed"],
    founders: [],
    now: "2026-03-10T12:00:00Z",
    leaseTakeover: policy,
  });

  it("counts a notice only once the agent clock has run out", () => {
    expect(foldLease(notice("2026-03-10T10:19:00Z")).takeover).toBeUndefined();
    expect(foldLease(notice("2026-03-10T10:20:00Z")).takeover?.by).toBe("taker");
  });

  it("reads the company's claim label instead of `claimed`", () => {
    const input = { ...notice("2026-03-10T10:19:00Z"), labels: ["in-progress"] };
    expect(foldLease(input).lease?.state).toBe("incomplete");
    expect(foldLease({ ...input, claimLabel: "in-progress" }).lease?.state).toBe("expired");
  });
});

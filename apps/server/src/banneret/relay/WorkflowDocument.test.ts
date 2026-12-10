import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { readSandboxPolicy, requireSandboxAdmission } from "../lease/SandboxAdmission.ts";
import { ref, sandboxPolicyFixture } from "../lease/leaseTracker.testkit.ts";

import { NO_WORKFLOW, readWorkflow } from "./WorkflowDocument.ts";

const vendor = { id: "waiting_on_vendor", label: "Waiting on vendor", freeToContinueDefault: true };

describe("readWorkflow", () => {
  it("reads the company's lease settings, and sets none without them", () => {
    expect(
      readWorkflow({
        workflow: {
          leases: {
            labels: { claimed: "in-progress" },
            assigneeCountsAsHold: true,
            maxPerPerson: 2,
          },
        },
      }),
    ).toMatchObject({
      claimLabel: "in-progress",
      assigneeCountsAsHold: true,
      maxLeasesPerPerson: 2,
    });
    expect(
      readWorkflow({
        workflow: {
          leases: { labels: { claimed: "a/b" }, assigneeCountsAsHold: "yes", maxPerPerson: 0 },
        },
      }),
    ).toEqual(NO_WORKFLOW);
  });

  it("reads a sandbox requirement without a Pool section", () => {
    const pool = { sandboxes: { required: "on" } };
    expect(readWorkflow({ sections: [], pool }).pool).toEqual(pool);
    expect(readWorkflow({ workflow: { pool } }).pool).toBeUndefined();
    expect(readWorkflow({ pool: { sandboxes: { required: "off" } } }).pool).toBeUndefined();
  });

  it.effect("rejects a capabilities response that predates the reported version", () =>
    Effect.gen(function* () {
      const relay = {
        capabilitiesVersion: Effect.succeed("new"),
        signedGet: () =>
          Effect.succeed({
            status: 200,
            etag: '"old"',
            body: { sections: [] },
            bytes: new Uint8Array(),
          }),
      };
      const rejected = yield* Effect.flip(readSandboxPolicy(relay));
      expect(rejected.detail).toContain("Couldn't confirm the company's sandbox rule");
    }),
  );

  it.effect.each([
    { confirmed: "new", admitted: true },
    { confirmed: "old", admitted: false },
  ])(
    "confirms a newer rule with one heartbeat before refusing ($confirmed: $admitted)",
    ({ confirmed, admitted }) =>
      Effect.gen(function* () {
        let version = "old";
        let confirms = 0;
        const relay = {
          capabilitiesVersion: Effect.sync(() => version),
          confirmCapabilitiesVersion: Effect.sync(() => {
            confirms++;
            version = confirmed;
            return version;
          }),
          signedGet: () =>
            Effect.succeed({
              status: 200,
              etag: '"new"',
              body: { sections: [] },
              bytes: new Uint8Array(),
            }),
        };
        const result = yield* Effect.result(readSandboxPolicy(relay));
        expect(result._tag === "Success").toBe(admitted);
        expect(confirms).toBe(1);
      }),
  );

  it.effect.each([
    { live: "newer", admitted: false },
    { live: undefined, admitted: false },
    { live: "new", admitted: true },
  ])(
    "a retry admits only the version still live after its own read (live: $live)",
    ({ live, admitted }) =>
      Effect.gen(function* () {
        let version: string | undefined = "old";
        let reads = 0;
        const relay = {
          capabilitiesVersion: Effect.sync(() => version),
          confirmCapabilitiesVersion: Effect.sync(() => (version = "new")),
          signedGet: () =>
            Effect.promise(async () => {
              // The first read predates the heartbeat; during the second a newer rule arrives.
              if (++reads === 2) version = live;
              return {
                status: 200,
                etag: reads === 1 ? '"old-ish"' : '"new"',
                body: { sections: [] },
                bytes: new Uint8Array(),
              };
            }),
        };
        const result = yield* Effect.result(readSandboxPolicy(relay));
        expect(result._tag === "Success").toBe(admitted);
      }),
  );

  it.effect.each([
    { arrived: "c-2", admitted: true },
    { arrived: "c-3", admitted: false },
  ])("admission when the first heartbeat names $arrived: $admitted", ({ arrived, admitted }) =>
    Effect.gen(function* () {
      const fixture = sandboxPolicyFixture(
        { sandboxes: { required: "on" } },
        { id: "sb_1", taskId: "t_1", ref },
      );
      // No heartbeat yet when admission reads the rule; one arrives before it finishes.
      let reads = 0;
      const relay = {
        ...fixture,
        status: fixture.status!,
        capabilitiesVersion: Effect.sync(() => (reads++ === 0 ? undefined : arrived)),
        signedGet: (path: string) =>
          Effect.map(fixture.signedGet(path), (reply) => ({ ...reply, etag: '"c-2"' })),
      };
      const result = yield* Effect.result(
        requireSandboxAdmission({ taskId: "t_1", ...ref }, relay, { bookingId: "sb_1" }),
      );
      expect(result._tag === "Success").toBe(admitted);
    }),
  );

  it.effect("a running outside booking cannot claim through the inside admission path", () =>
    Effect.gen(function* () {
      const fixture = sandboxPolicyFixture(
        { sandboxes: { required: "on" } },
        { id: "sb_1", taskId: "t_1", ref },
      );
      let connectionAttempts = 0;
      const relay = {
        ...fixture,
        status: fixture.status!,
        connectSandbox: () =>
          Effect.sync(() => {
            connectionAttempts++;
            return { bookingId: "sb_1", sandboxMachineId: "sandbox" };
          }),
        sandbox: (action: Parameters<typeof fixture.sandbox>[0]) =>
          Effect.map(fixture.sandbox(action), (booking) => ({
            ...booking,
            control: "outside" as const,
          })),
      };
      const rejected = yield* Effect.flip(
        requireSandboxAdmission({ taskId: "t_1", ...ref }, relay, { bookingId: "sb_1" }),
      );
      expect(rejected).toMatchObject({
        reason: "refused",
        detail: "Take this outside booking from its bound chat or a confirmed device.",
      });
      expect(connectionAttempts).toBe(0);
    }),
  );

  it("reads nothing from capabilities without a document", () => {
    expect(readWorkflow({ displayName: "Acme" })).toEqual(NO_WORKFLOW);
    expect(readWorkflow({ workflow: {} })).toEqual(NO_WORKFLOW);
    expect(readWorkflow(null)).toEqual(NO_WORKFLOW);
  });

  it("keeps the company's reasons in order, with labels exactly as given", () => {
    const qa = { id: "qa_rejected", label: "QA rejected", freeToContinueDefault: false };
    expect(
      readWorkflow({ workflow: { release: { reasons: [vendor, qa] } } }).releaseReasons,
    ).toEqual([vendor, qa]);
  });

  it.each([
    ["x", true],
    ["🧪".repeat(80), true],
    ["🧪".repeat(81), false],
    ["", false],
    ["  ", false],
    ["  Waiting on vendor  ", true],
    ["a\nb", false],
    ["a\rb", false],
    ["a\u2028b", false],
    ["a\u2029b", false],
  ])("validates the release reason label %j", (label, valid) => {
    const entry = { ...vendor, label };
    expect(readWorkflow({ workflow: { release: { reasons: [entry] } } }).releaseReasons).toEqual(
      valid ? [entry] : [],
    );
  });

  it("leaves out broken, reserved and repeated entries, and stops at 32", () => {
    const reasons = [
      vendor,
      { ...vendor, label: "Again" },
      { id: "other", label: "Other", freeToContinueDefault: false },
      { id: "take_failed", label: "Take failed", freeToContinueDefault: false },
      { id: "Vacation", label: "Vacation", freeToContinueDefault: false },
      { id: "empty", label: "  ", freeToContinueDefault: false },
      { id: "long", label: "x".repeat(81), freeToContinueDefault: false },
      { id: "two_lines", label: "a\nb", freeToContinueDefault: false },
      { id: "no_default", label: "No default" },
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `r${i}`,
        label: `R ${i}`,
        freeToContinueDefault: false,
      })),
    ];
    const read = readWorkflow({ workflow: { release: { reasons } } }).releaseReasons ?? [];
    expect(read.slice(0, 2)).toEqual([
      vendor,
      { id: "no_default", label: "No default", freeToContinueDefault: false },
    ]);
    expect(read).toHaveLength(32);
  });

  it("treats an empty list as the company offering only other", () => {
    expect(readWorkflow({ workflow: { release: { reasons: [] } } }).releaseReasons).toEqual([]);
  });

  it("reads the pause label from leases, and none when the key is absent", () => {
    expect(
      readWorkflow({ workflow: { leases: { labels: { paused: "on-hold" } } } }).pauseLabel,
    ).toBe("on-hold");
    const label = "🧪".repeat(48);
    expect(
      readWorkflow({ workflow: { leases: { labels: { paused: ` ${label} ` } } } }).pauseLabel,
    ).toBe(label);
    expect(readWorkflow({ workflow: { leases: {} } }).pauseLabel).toBeNull();
    expect(
      readWorkflow({ workflow: { leases: { labels: { paused: " " } } } }).pauseLabel,
    ).toBeNull();
  });

  it.each([".", "..", " .. ", "/", "on/hold", "x".repeat(51), "on\u2028hold"])(
    "ignores an invalid pause label %j",
    (paused) => {
      expect(readWorkflow({ workflow: { leases: { labels: { paused } } } }).pauseLabel).toBeNull();
    },
  );
});

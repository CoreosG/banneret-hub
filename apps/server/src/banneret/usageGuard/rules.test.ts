import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import { firstUsableAccount } from "./accounts.ts";
import { accountKeyOf, crossings, effectiveThresholds, readUsage, type Reading } from "./rules.ts";
import { LATER_RESET, RESET, T0, limits, provider } from "./fixtures.testkit.ts";

const read = (percent: number, resetsAt: string | undefined = RESET): Reading =>
  readUsage(limits(percent, resetsAt), T0);

describe("readUsage", () => {
  it("takes the highest used percent among windows that count", () => {
    const reading = readUsage(
      {
        ...limits(40),
        windows: [
          { id: "a", kind: "session", label: "A", usedPercent: 40, resetsAt: RESET },
          { id: "b", kind: "weekly", label: "B", usedPercent: 72, resetsAt: RESET },
        ],
      },
      T0,
    );
    assert.deepStrictEqual(reading.kind === "percent" && reading.percent, 72);
  });

  it("counts only windows that apply to the model", () => {
    const scoped: ServerProviderUsageLimits = {
      ...limits(10),
      windows: [
        { id: "all", kind: "session", label: "All", usedPercent: 10 },
        { id: "fable", kind: "weekly", label: "F", usedPercent: 95, modelIds: ["fable"] },
      ],
    };
    const other = readUsage(scoped, T0, "opus");
    const fable = readUsage(scoped, T0, "fable");
    assert.strictEqual(other.kind === "percent" && other.percent, 10);
    assert.strictEqual(fable.kind === "percent" && fable.percent, 95);
  });

  it("is unreadable without a reading, when the probe is unavailable, or when access is missing", () => {
    assert.strictEqual(readUsage(undefined, T0).kind, "unreadable");
    assert.strictEqual(
      readUsage({ ...limits(90), unavailable: { reason: "probeFailed" } }, T0).kind,
      "unreadable",
    );
    assert.strictEqual(readUsage({ ...limits(90), needsUsageAccess: true }, T0).kind, "unreadable");
    assert.strictEqual(readUsage({ ...limits(90), windows: [] }, T0).kind, "unreadable");
  });

  it("does not use a window that has already reset", () => {
    assert.strictEqual(readUsage(limits(99, "2026-12-06T09:00:00.000Z"), T0).kind, "unreadable");
  });
});

describe("accountKeyOf", () => {
  it("joins instances that share a credential and keeps others apart", () => {
    const shared = { ...limits(1), credentialFingerprint: "abc" };
    assert.strictEqual(
      accountKeyOf(provider("claude-1", "claude", shared)),
      accountKeyOf(provider("claude-2", "claude", shared)),
    );
    assert.strictEqual(accountKeyOf(provider("codex", "codex", limits(1))), "codex");
  });
});

describe("effectiveThresholds", () => {
  const key = "claude";
  it("takes the lower of the person's and the company's value", () => {
    const { effective, companySet } = effectiveThresholds(
      { warn: 70, stop: 95 },
      { thresholds: { stop: 90 } },
      key,
    );
    assert.deepStrictEqual(effective, { warn: 70, stop: 90 });
    assert.deepStrictEqual(companySet, ["stop"]);
  });
  it("ignores a company value above the account's", () => {
    const { effective, companySet } = effectiveThresholds(
      { stop: 90 },
      { thresholds: { stop: 99 } },
      key,
    );
    assert.deepStrictEqual(effective, { stop: 90 });
    assert.deepStrictEqual(companySet, []);
  });
  it("lets a company add a threshold the account lacks but never remove one", () => {
    const { effective } = effectiveThresholds(
      { warn: 60 },
      { accounts: { [key]: { stop: 85 } } },
      key,
    );
    assert.deepStrictEqual(effective, { warn: 60, stop: 85 });
  });
  it("gives a company-provided account only the company's thresholds", () => {
    const { effective } = effectiveThresholds(
      { warn: 10, stop: 20 },
      { provided: [key], thresholds: { stop: 90 } },
      key,
    );
    assert.deepStrictEqual(effective, { stop: 90 });
  });
});

describe("crossings", () => {
  const effective = { warn: 80, stop: 95 } as const;
  const step = (reading: Reading, marks = {}, nowMs = T0) =>
    crossings({ reading, effective, marks, nowMs });

  it("fires nothing below every threshold", () => {
    assert.deepStrictEqual(step(read(50)).fired, []);
  });
  it("fires a threshold once per window", () => {
    const first = step(read(82));
    assert.deepStrictEqual(first.fired, ["warn"]);
    assert.deepStrictEqual(step(read(90), first.marks).fired, []);
    assert.deepStrictEqual(step(read(96), first.marks).fired, ["stop"]);
  });
  it("arms again after the percent falls below it", () => {
    const first = step(read(82));
    const dropped = step(read(10), first.marks);
    assert.deepStrictEqual(dropped.marks, {});
    assert.deepStrictEqual(step(read(85), dropped.marks).fired, ["warn"]);
  });
  it("arms again when the window it fired in has reset", () => {
    const first = step(read(82));
    const after = Date.parse(RESET) + 1;
    assert.deepStrictEqual(step(read(85, LATER_RESET), first.marks, after).fired, ["warn"]);
  });
  it("fires when the guard is first on and usage is already above a threshold", () => {
    assert.deepStrictEqual(step(read(97)).fired, ["warn", "stop"]);
  });
  it("does nothing and keeps its marks when usage cannot be read", () => {
    const first = step(read(82));
    const unreadable = step({ kind: "unreadable" }, first.marks);
    assert.deepStrictEqual(unreadable.fired, []);
    assert.deepStrictEqual(unreadable.marks, first.marks);
  });
});

describe("firstUsableAccount", () => {
  const percent = (value: number) => ({ reading: read(value), stopped: false });
  const lookups: Record<string, { reading: Reading; stopped: boolean }> = {
    a: percent(50),
    b: percent(20),
    gone: { reading: { kind: "unreadable" }, stopped: false },
    held: { reading: read(10), stopped: true },
  };
  const lookup = (key: string) => lookups[key]!;

  it("takes the first entry that is on, readable, not stopped and under its limit", () => {
    const pick = firstUsableAccount(
      [
        { accountKey: "gone", on: true },
        { accountKey: "held", on: true },
        { accountKey: "a", on: true, underPercent: 40 },
        { accountKey: "b", on: false },
        { accountKey: "b", on: true, underPercent: 30 },
      ],
      lookup,
    );
    assert.strictEqual(pick.kind === "use" && pick.accountKey, "b");
    assert.deepStrictEqual(
      pick.skipped.map((entry) => entry.reason),
      ["unreadable", "stopped", "over_limit", "off"],
    );
  });
  it("waits for the owner when none qualifies and says why", () => {
    const wait = (entries: Parameters<typeof firstUsableAccount>[0]) => {
      const pick = firstUsableAccount(entries, lookup);
      return pick.kind === "wait_for_owner" ? pick.reason : "use";
    };
    assert.strictEqual(wait([{ accountKey: "gone", on: true }]), "unreadable");
    assert.strictEqual(wait([{ accountKey: "held", on: true }]), "stopped");
    assert.strictEqual(
      wait([{ accountKey: "a", on: true, underPercent: 10 }]),
      "no_account_under_limit",
    );
    assert.strictEqual(wait([{ accountKey: "a", on: false }]), "no_account_on");
    assert.strictEqual(wait([]), "no_account_on");
  });
  it("treats the limit as exclusive", () => {
    const pick = firstUsableAccount([{ accountKey: "a", on: true, underPercent: 50 }], lookup);
    assert.strictEqual(pick.kind, "wait_for_owner");
  });
});

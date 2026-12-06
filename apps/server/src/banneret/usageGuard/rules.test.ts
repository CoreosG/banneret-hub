import { assert, describe, it } from "@effect/vitest";
import { firstUsableAccount } from "./accounts.ts";
import {
  accountKeysOf,
  crossings,
  effectiveThresholds,
  newestReading,
  readUsage,
  windowAppliesToModel,
  type Reading,
} from "./rules.ts";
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
    assert.strictEqual(reading.kind === "percent" && reading.windows.length, 2);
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

  it("counts a Codex credit window only for plans without plan windows", () => {
    const credit = { id: "individual", kind: "other", label: "Credits", usedPercent: 99 } as const;
    const plan = { id: "primary", kind: "session", label: "Plan", usedPercent: 10 } as const;
    const withPlan = readUsage({ ...limits(1), windows: [plan, credit] }, T0, "codex");
    assert.strictEqual(withPlan.kind === "percent" && withPlan.percent, 10);
    const alone = readUsage({ ...limits(1), windows: [credit] }, T0, "codex");
    assert.strictEqual(alone.kind === "percent" && alone.percent, 99);
  });
});

describe("newestReading", () => {
  it("takes the newest readable probe, not the first", () => {
    const old = readUsage(limits(95, RESET, "2026-12-06T08:00:00.000Z"), T0);
    const fresh = readUsage(limits(20, RESET, "2026-12-06T09:59:00.000Z"), T0);
    const pick = newestReading([old, fresh]);
    assert.strictEqual(pick.kind === "percent" && pick.percent, 20);
    assert.strictEqual(newestReading([{ kind: "unreadable" }, old]).kind, "percent");
  });
});

describe("windowAppliesToModel", () => {
  it("holds every model for an account-wide window", () => {
    assert.isTrue(windowAppliesToModel({ driver: "claude", windowId: "weekly" }, "opus"));
  });
  it("holds only the models a model-specific window names", () => {
    const scope = { driver: "claude", windowId: "fable", modelIds: ["fable"] };
    assert.isTrue(windowAppliesToModel(scope, "fable"));
    assert.isFalse(windowAppliesToModel(scope, "opus"));
  });
  it("keeps the per-driver pools apart", () => {
    assert.isTrue(windowAppliesToModel({ driver: "cursor", windowId: "autoPercentUsed" }, "auto"));
    assert.isFalse(
      windowAppliesToModel({ driver: "cursor", windowId: "autoPercentUsed" }, "gpt-5"),
    );
    assert.isTrue(
      windowAppliesToModel({ driver: "cursor", windowId: "totalPercentUsed" }, "gpt-5"),
    );
    assert.isFalse(
      windowAppliesToModel({ driver: "antigravity", windowId: "gemini-x" }, "claude-opus"),
    );
    assert.isFalse(
      windowAppliesToModel({ driver: "opencode", windowId: "go_week" }, "other/model"),
    );
  });
});

describe("accountKeysOf", () => {
  const key = (instances: ReturnType<typeof provider>[]) =>
    Object.fromEntries(accountKeysOf(instances));
  it("joins instances that share a sign-in email and keeps others apart", () => {
    const keys = key([
      provider("claude-1", "claude", limits(1), {
        auth: { status: "authenticated", email: "Person-A@Example.test" },
      } as never),
      provider("claude-2", "claude", limits(1), {
        auth: { status: "authenticated", email: "person-a@example.test" },
      } as never),
      provider("claude-3", "claude", limits(1), {
        auth: { status: "authenticated", email: "person-b@example.test" },
      } as never),
    ]);
    assert.strictEqual(keys["claude-1"], keys["claude-2"]);
    assert.notStrictEqual(keys["claude-1"], keys["claude-3"]);
  });
  it("tells provider workspaces of one email apart, and joins an instance without one", () => {
    const auth = (workspaceId?: string) =>
      ({ auth: { status: "authenticated", email: "person-a@example.test", workspaceId } }) as never;
    const keys = key([
      provider("one", "claude", limits(1), auth("ws-1")),
      provider("two", "claude", limits(1), auth("ws-2")),
      provider("loose", "claude", limits(1), auth()),
    ]);
    assert.notStrictEqual(keys["one"], keys["two"]);
    assert.strictEqual(keys["loose"], "loose");
    const single = key([
      provider("one", "claude", limits(1), auth("ws-1")),
      provider("loose", "claude", limits(1), auth()),
    ]);
    assert.strictEqual(single["one"], single["loose"]);
  });
  it("falls back to the credential fingerprint, then to the instance", () => {
    const shared = { ...limits(1), credentialFingerprint: "abc" };
    const keys = key([
      provider("a", "claude", shared),
      provider("b", "claude", shared),
      provider("codex", "codex", limits(1)),
    ]);
    assert.strictEqual(keys["a"], keys["b"]);
    assert.strictEqual(keys["codex"], "codex");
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
  const step = (percent: number, marks = {}, nowMs = T0, resetsAt: string | null = RESET) =>
    crossings({
      window: { percent, ...(resetsAt === null ? {} : { resetsAt }) },
      effective,
      marks,
      nowMs,
    });

  it("fires nothing below every threshold", () => {
    assert.deepStrictEqual(step(50).fired, []);
  });
  it("fires a threshold once per window", () => {
    const first = step(82);
    assert.deepStrictEqual(first.fired, ["warn"]);
    assert.deepStrictEqual(step(90, first.marks).fired, []);
    assert.deepStrictEqual(step(96, first.marks).fired, ["stop"]);
  });
  it("stays latched when usage falls back before the window resets", () => {
    const first = step(96);
    assert.deepStrictEqual(first.fired, ["warn", "stop"]);
    const dropped = step(10, first.marks);
    assert.deepStrictEqual(dropped.fired, []);
    assert.deepStrictEqual(dropped.marks, first.marks);
    assert.deepStrictEqual(step(97, dropped.marks).fired, []);
  });
  it("arms again when the window it fired in has reset", () => {
    const first = step(82);
    const after = Date.parse(RESET) + 1;
    assert.deepStrictEqual(step(85, first.marks, after, LATER_RESET).fired, ["warn"]);
  });
  it("arms again after a drop only for a window with no reset time", () => {
    const first = step(82, {}, T0, null);
    assert.deepStrictEqual(step(10, first.marks, T0, null).marks, {});
    assert.deepStrictEqual(step(85, step(10, first.marks, T0, null).marks, T0, null).fired, [
      "warn",
    ]);
  });
  it("fires when the guard is first on and usage is already above a threshold", () => {
    assert.deepStrictEqual(step(97).fired, ["warn", "stop"]);
  });
  it("drops a threshold the account no longer has", () => {
    const first = step(82);
    const result = crossings({
      window: { percent: 82, resetsAt: RESET },
      effective: {},
      marks: first.marks,
      nowMs: T0,
    });
    assert.deepStrictEqual(result.marks, {});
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

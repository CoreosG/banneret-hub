import { describe, expect, it } from "vite-plus/test";
import { account, COMPANY, preview, status } from "./fixtures.testkit";
import {
  accountState,
  chipFor,
  headerChip,
  moveUp,
  previewSummary,
  removeAt,
  settingsOf,
  shortLabel,
  switchProblem,
  thresholdChoices,
  withThreshold,
} from "./logic";

describe("chipFor", () => {
  const base = status().accounts[0]!;
  it("shows nothing below Warn, with the guard off, or outside the account's workspaces", () => {
    const normal = account("claude:x", "Claude · person-a");
    expect(chipFor(normal, "personal")).toBeNull();
    expect(chipFor({ ...base, enabled: false }, "other")).toBeNull();
    expect(chipFor(base, "not-a-workspace")).toBeNull();
  });
  it("follows each workspace's own state and adds a company's stricter cap", () => {
    expect(chipFor(base, COMPANY)).toEqual({ kind: "warn", text: "Claude 86% · stop at 90%" });
    expect(chipFor(base, "personal", () => "Codex")).toEqual({
      kind: "switch",
      text: "Claude 86% · on Codex",
    });
  });
  it("says stopped and unknown, and never a percent it cannot read", () => {
    const stopped = account("claude:y", "Claude · person-a", {
      workspaces: [{ ...base.workspaces[0]!, state: "stopped", switch: undefined as never }],
    });
    expect(chipFor(stopped, "personal")?.text).toBe("Claude 86% · stopped");
    const unknown = status().accounts[2]!;
    expect(chipFor(unknown, "personal")).toEqual({ kind: "unknown", text: "Cursor usage unknown" });
  });
  it("shows no money anywhere", () => {
    for (const chip of status().accounts.map((entry) => chipFor(entry, COMPANY))) {
      expect(chip?.text ?? "").not.toMatch(/[$€£]/);
    }
  });
});

describe("headerChip", () => {
  it("picks the most urgent chip of the accounts a workspace uses", () => {
    const stopped = status({
      accounts: [
        status().accounts[0]!,
        account("claude:z", "Claude · person-b", {
          workspaces: [{ ...status().accounts[0]!.workspaces[1]!, state: "stopped" }],
        }),
      ],
    });
    expect(headerChip(stopped, COMPANY)?.kind).toBe("stop");
    expect(headerChip(undefined, COMPANY)).toBeNull();
  });
});

describe("account state", () => {
  it("is the most urgent state across workspaces, off when the guard is off", () => {
    expect(accountState(status().accounts[0]!)).toBe("switched");
    expect(accountState({ ...status().accounts[0]!, enabled: false })).toBe("off");
    expect(accountState(status().accounts[2]!)).toBe("unreadable");
    expect(accountState(status().accounts[3]!)).toBe("normal");
  });
});

describe("thresholds and fallbacks", () => {
  it("sets and clears one threshold without touching the others", () => {
    expect(withThreshold({ warn: 70, stop: 95 }, "stop", null)).toEqual({ warn: 70 });
    expect(withThreshold({ warn: 70 }, "switch", 85)).toEqual({ warn: 70, switch: 85 });
    expect(thresholdChoices[0]).toBeNull();
    expect(thresholdChoices.at(-1)).toBe(100);
  });
  it("moves a fallback up and removes one", () => {
    expect(moveUp(["a", "b", "c"], 2)).toEqual(["a", "c", "b"]);
    expect(moveUp(["a", "b"], 0)).toEqual(["a", "b"]);
    expect(removeAt(["a", "b", "c"], 1)).toEqual(["a", "c"]);
  });
  it("gives a workspace with nothing saved the defaults", () => {
    expect(settingsOf(status(), "elsewhere")).toEqual({
      workspaceId: "elsewhere",
      fallbacks: [],
      options: {
        runningChats: false,
        orchestrator: false,
        switchBack: false,
        withoutAsking: false,
      },
    });
  });
});

describe("words", () => {
  it("summarises a preview and names problems plainly", () => {
    expect(previewSummary(preview)).toBe("2 projects, 1 chat now, 1 chat after its turn");
    expect(shortLabel({ label: "Claude · person-a" })).toBe("Claude");
    expect(switchProblem("preview_changed", "x")).toBe("Preview changed, review again.");
    expect(switchProblem("not_person", "x")).toBe("Only you can do this, from the Hub.");
    expect(switchProblem(undefined, "Boom")).toBe("Boom");
  });
});

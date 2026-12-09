import type { BanneretFeedToday } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  blockView,
  healthSummary,
  initial,
  needsFigure,
  sourceName,
  splitStuck,
  stuckBoards,
  stuckOnBoard,
  todayCounts,
  workingNow,
  workingTitle,
  workingTone,
} from "./today.logic";

const block = { state: "ok", items: [], notMeasured: [] };
const nm = { source: "work_tracker", reason: "not_configured", since: "2026-11-26T08:00:00.000Z" };

describe("today blocks", () => {
  it("shows rows, else says a block is not measured, and only then calls it empty", () => {
    expect(blockView({ items: [1], notMeasured: [nm] })).toBe("rows");
    expect(blockView({ items: [], notMeasured: [nm] })).toBe("not_measured");
    expect(blockView({ items: [], notMeasured: [] })).toBe("empty");
  });

  it("includes the same scoped held calls in the badge and Today, even when no relay items are loaded", () => {
    const today: BanneretFeedToday = {
      generatedAt: "2026-11-26T10:00:00.000Z",
      needsYou: {
        ...block,
        items: [{ id: "n1", kind: "mention", title: "t", createdAt: "x" }],
        nextCursor: "c1",
      },
      shipped: block,
      working: block,
      stuck: block,
      health: { ...block, alarms: [] },
    };
    const none = {
      needsCount: null,
      needs: null,
      needsNextCursor: null,
      sections: ["today", "needs"],
      sectionsKnown: true,
      today,
    };
    // The relay's own count wins.
    expect(todayCounts(today, needsFigure({ ...none, needsCount: 7 }, 20), false)).toEqual({
      needs: "27",
      stuck: null,
      shipped: null,
      sinceVisit: false,
    });
    // The loaded Needs you list comes next, with "+" while more pages wait.
    const needs = today.needsYou.items;
    expect(needsFigure({ ...none, needs, needsNextCursor: "c2" }, 2)).toBe("3+");
    expect(needsFigure({ ...none, needs }, 2)).toBe("3");
    expect(needsFigure(none, 2)).toBe("3+");
    expect(needsFigure({ ...none, today: null }, 20)).toBe("20");
    expect(needsFigure({ ...none, sections: ["today"], needsCount: 7 }, 2)).toBe("2");
    expect(needsFigure({ ...none, today: null }, 0)).toBeNull();
  });

  it("sums failing and warning health, and nothing when all is well", () => {
    expect(healthSummary([{ state: "bad" }, { state: "warning" }, { state: "warning" }])).toBe(
      "1 failing · 2 warnings",
    );
    expect(healthSummary([{ state: "good" }, { state: "not_measured" }])).toBeNull();
  });

  it("tones a person's dot by state and draws an initial for any login", () => {
    expect(workingTone("working")).toBe("ok");
    expect(workingTone("waiting")).toBe("warn");
    expect(workingTone("brand_new")).toBe("muted");
    expect(workingTone(undefined)).toBe("muted");
    expect(initial("mira-dev")).toBe("M");
    expect(initial(" ")).toBe("?");
  });
});

describe("Working now", () => {
  it("lists agents that are working or waiting, and leaves out idle, stopped and not heard from", () => {
    const rows = ["working", "waiting", "idle", "stopped", "not_heard_from"].map((state) => ({
      state,
    }));
    expect(workingNow(rows).map((row) => row.state)).toEqual(["working", "waiting"]);
  });

  it("drops rows with no state even when a session count is reported", () => {
    const person = { login: "agent-owner" };
    const items: BanneretFeedToday["working"]["items"] = [
      { person },
      { person, sessions: 0 },
      { person, sessions: 1 },
    ];
    expect(workingNow(items)).toEqual([]);
  });

  it("titles a row by task, else thread, else the machine, and never by branch", () => {
    const none = { taskTitle: undefined, threadTitle: undefined, machineLabel: undefined };
    expect(workingTitle({ ...none, taskTitle: "Ship it", threadTitle: "A thread" })).toEqual({
      kind: "task",
      text: "Ship it",
    });
    expect(workingTitle({ ...none, taskTitle: " ", threadTitle: "A thread" }).text).toBe(
      "A thread",
    );
    expect(workingTitle({ ...none, machineLabel: "Bo desktop" }).text).toBe(
      "Agent session on Bo desktop",
    );
    expect(workingTitle(none).text).toBe("Agent session on another machine");
  });
});

describe("source names", () => {
  it("uses the relay's words, else the id spoken aloud; a label that repeats an id counts as none", () => {
    expect(sourceName("CI queue", "github_checks")).toBe("CI queue");
    expect(sourceName(undefined, "github_checks")).toBe("Github checks");
    expect(sourceName("github_checks", "github_checks")).toBe("Github checks");
    expect(sourceName("ci_queue", "ci_queue", "github_checks")).toBe("Ci queue");
    expect(sourceName("", "", "host_disk")).toBe("Host disk");
  });
});

describe("Stuck", () => {
  const NOW = Date.parse("2026-12-01T12:00:00.000Z");
  const day = 24 * 3600;
  const at = (days: number) => new Date(NOW - days * day * 1000).toISOString();
  const items = [{ since: at(1) }, { since: at(7) }, { since: at(10) }, { since: "nonsense" }];

  it("folds what is older than the cutoff, and nothing without one", () => {
    const { recent, older } = splitStuck(items, 7 * day, NOW);
    expect(older.map((item) => item.since)).toEqual([at(10)]);
    expect(recent).toHaveLength(3);
    expect(splitStuck(items, undefined, NOW).older).toEqual([]);
  });

  const boards = {
    boards: ["one", "two"].map((id, index) => ({
      id,
      title: id,
      mode: "dev",
      source: { kind: "filter" },
      counts: {},
      board:
        index === 0
          ? {
              state: "ok",
              notMeasured: [],
              columns: [],
              cards: [{ task: { id: "t1" } }],
            }
          : null,
    })),
  } as never;

  it("offers a board filter only with more than one board, and keeps items by their task", () => {
    expect(stuckBoards(boards).map((board) => board.id)).toEqual(["one", "two"]);
    expect(stuckBoards({ boards: [] })).toEqual([]);
    expect(stuckBoards(null)).toEqual([]);
    const list = [{ task: { id: "t1" } }, { task: { id: "t2" } }, {}];
    expect(stuckOnBoard(list, boards, "one")).toEqual([{ task: { id: "t1" } }]);
    expect(stuckOnBoard(list, boards, "two")).toEqual([]);
  });
});

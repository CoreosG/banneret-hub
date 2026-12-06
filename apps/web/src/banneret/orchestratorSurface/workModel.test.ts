import { describe, expect, it } from "vite-plus/test";

import { pullRequestRows, projectOrchestratorRow, workRows, workStatus } from "./workModel";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const shell = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    environmentId: "desk",
    title: `Thread ${id}`,
    runtime: { status: "idle", activityStartedAt: "2026-12-06T11:48:00.000Z" },
    lineage: { parentThreadId: "orch", relationshipToParent: "subagent", rootThreadId: "orch" },
    archivedAt: null,
    deletedAt: undefined,
    updatedAt: "2026-12-06T11:00:00.000Z",
    ...extra,
  }) as never;
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  runtime: { status, activityStartedAt: "2026-12-06T11:48:00.000Z" },
  ...extra,
});
const orch = { environmentId: "desk", threadId: "orch" };

describe("workStatus", () => {
  it.each([
    [run("running"), "running"],
    [run("queued"), "running"],
    [run("running", { blockedOnThreadWait: true }), "waiting"],
    [run("waiting"), "waiting"],
    [run("idle", { hasPendingUserInput: true }), "waiting"],
    [run("running", { hasPendingApprovals: true }), "waiting"],
    [run("failed"), "stuck"],
    [run("interrupted"), "stuck"],
    [run("completed"), "finished"],
    [run("idle"), "finished"],
  ])("maps %j to %s", (input, status) => expect(workStatus(shell("a", input))).toBe(status));
});

describe("workRows", () => {
  it("lists only live children of this orchestrator, stuck first, with plain meta", () => {
    const rows = workRows(
      [
        shell("run", run("running")),
        shell("stuck", run("failed")),
        shell("chat", {
          lineage: { parentThreadId: "orch", relationshipToParent: "fork", rootThreadId: "orch" },
        }),
        shell("other", {
          lineage: {
            parentThreadId: "else",
            relationshipToParent: "subagent",
            rootThreadId: "else",
          },
        }),
        shell("gone", { archivedAt: "2026-12-06T10:00:00.000Z" }),
      ],
      orch,
      NOW,
    );
    expect(rows.map((row) => [row.threadId, row.status, row.kind])).toEqual([
      ["stuck", "stuck", "agent"],
      ["run", "running", "agent"],
      ["chat", "finished", "chat"],
    ]);
    expect(rows[1]?.meta).toBe("Agent · running since 12 min ago");
    expect(rows[2]?.meta).toBe("Chat · 1 h ago");
  });
});

describe("pullRequestRows", () => {
  const link = (number: number, state: "open" | "merged", checks: "failing" | null = null) => ({
    host: "github.com",
    repository: "acme/web",
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    snapshot: { state, title: `Change ${number}`, isDraft: false, checksState: checks },
  });
  it("lists each pull request once, open first", () => {
    const rows = pullRequestRows(
      [
        shell("a", { pullRequests: [link(7, "merged"), link(9, "open", "failing")] }),
        shell("b", { pullRequests: [link(9, "open", "failing")] }),
        shell("c", {
          lineage: { parentThreadId: "else", relationshipToParent: null, rootThreadId: "else" },
          pullRequests: [link(1, "open")],
        }),
      ],
      orch,
    );
    expect(rows.map((row) => [row.number, row.state, row.checks])).toEqual([
      [9, "open", "failing"],
      [7, "merged", null],
    ]);
  });
});

describe("projectOrchestratorRow", () => {
  const project = shell("proj", {
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "proj" },
  });
  const under = (id: string, status: string) =>
    shell(id, {
      ...run(status),
      lineage: { parentThreadId: "proj", relationshipToParent: "subagent", rootThreadId: "proj" },
    });
  it("is working while an agent under it runs and counts the unfinished ones", () => {
    const row = projectOrchestratorRow(
      project,
      "p1",
      [project, under("x", "running"), under("y", "waiting"), under("z", "completed")],
      "2026-12-06T11:54:00.000Z",
    );
    expect([row.status, row.agents, row.lastReportAt]).toEqual([
      "working",
      2,
      "2026-12-06T11:54:00.000Z",
    ]);
  });
  it("is quiet with nothing running and no report yet", () => {
    const row = projectOrchestratorRow(project, "p1", [project], null);
    expect([row.status, row.agents, row.lastReportAt]).toEqual(["quiet", 0, null]);
  });
});

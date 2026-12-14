import { workspaceSubagents } from "../workspaceSubagents";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  foldFinishedAgents,
  pullRequestRows,
  projectOrchestratorRow,
  workRows,
  workStatus,
} from "./workModel";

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
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  /** A thread under `parent` as the Subagents tab reads it. */
  const agent = (id: string, parent: string, status: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      title: `Agent ${id}`,
      status,
      activityRunStatus: status === "running" ? "running" : null,
      activityRunStartedAt: at("2026-12-06T11:48:00.000Z"),
      createdAt: at("2026-12-06T10:00:00.000Z"),
      updatedAt: at("2026-12-06T11:00:00.000Z"),
      creationSource: "agent",
      pendingBackgroundTasks: [],
      lineage: { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: "orch" },
      ...extra,
    }) as never;
  /** A task the orchestrator delegated; without a child thread unless one is named. */
  const task = (id: string, extra: Record<string, unknown>) =>
    ({
      id,
      runId: null,
      origin: "app_owned",
      childThreadId: null,
      prompt: "",
      title: null,
      model: null,
      status: "running",
      result: null,
      startedAt: at("2026-12-06T11:48:00.000Z"),
      completedAt: null,
      updatedAt: at("2026-12-06T11:48:00.000Z"),
      ...extra,
    }) as never;
  const tree = (shells: never[], subagents: never[] = []) =>
    deriveThreadSubagentsOverview({
      currentThreadId: "orch" as never,
      projection: { runs: [], subagents },
      shells,
    });
  const chat = (id: string, extra: Record<string, unknown> = {}) =>
    shell(id, {
      lineage: { parentThreadId: "orch", relationshipToParent: "fork", rootThreadId: "orch" },
      ...extra,
    });
  const summary = (rows: ReturnType<typeof workRows>) =>
    rows.map((row) => [row.title, row.kind, row.depth, row.word]);

  it("excludes stopped agents and chats in another workspace before counting stuck work", () => {
    const rows = workRows(
      tree([agent("audit", "orch", "interrupted"), agent("current", "orch", "running")]),
      [shell("audit"), shell("current"), chat("old")],
      orch,
      NOW,
      (_environmentId, id) => (id === "current" ? "here" : "other"),
    );
    expect(rows.map((row) => row.title)).toEqual(["Agent current"]);
  });

  it("keeps offline links and provider tasks but excludes another workspace's remote child and nested branch", () => {
    const remote = { environmentId: "mac", threadId: "remote", label: "Mac", title: "Remote" };
    const rows = workRows(
      tree(
        [agent("former", "orch", "completed"), agent("nested", "former", "failed")],
        [
          task("elsewhere", { remoteChild: remote }),
          task("offline", { remoteChild: { ...remote, environmentId: "away", title: "Offline" } }),
          task("local", { title: "Provider task" }),
        ],
      ),
      [],
      orch,
      NOW,
      (environment, id) =>
        environment === "away"
          ? "absent"
          : environment === "mac" || id === "former"
            ? "other"
            : "here",
    );
    expect(rows.map((row) => row.title).sort()).toEqual(["Offline", "Provider task"]);
  });

  it("removes the old stopped child from the strip count as well as the list", () => {
    const overview = workspaceSubagents(
      {
        currentThreadId: "orch" as never,
        shells: [agent("audit", "orch", "interrupted"), agent("current", "orch", "running")],
        projection: {
          runs: [],
          subagents: [
            task("old", { childThreadId: "audit", status: "interrupted" }),
            task("remote", {
              remoteChild: { environmentId: "mac", threadId: "away", title: "Other", label: "Mac" },
            }),
          ],
        },
      },
      "desk",
      (_, id) => (id === "current" ? "here" : "other"),
    );
    expect(overview.totalCount).toBe(1);
    expect(overview.rows.map((row) => row.childThreadId)).toEqual(["current"]);
  });

  it("nests agents as the Subagents tab does, with its status words", () => {
    const rows = workRows(
      tree([
        agent("a", "orch", "completed"),
        agent("a1", "a", "running"),
        agent("a2", "a1", "completed"),
      ]),
      [],
      orch,
      NOW,
    );
    expect(summary(rows)).toEqual([
      ["Agent a", "agent", 0, "Done"],
      ["Agent a1", "agent", 1, "Running"],
      ["Agent a2", "agent", 2, "Done"],
    ]);
    expect(rows[1]?.meta).toBe("Agent · running since 12 min ago");
    expect(rows[1]?.thread).toEqual({ environmentId: "desk", threadId: "a1" });
  });

  it("keeps chats beside the agents, and an agent with everything under it, stuck first", () => {
    const rows = workRows(
      tree([
        agent("done", "orch", "completed"),
        agent("parent", "orch", "completed"),
        agent("broken", "parent", "failed"),
      ]),
      [
        // The tree's own threads are also in the thread list, and must not be listed twice.
        shell("done"),
        shell("parent"),
        chat("talk", run("running")),
        chat("gone", { archivedAt: "2026-12-06T10:00:00.000Z" }),
        chat("elsewhere", {
          lineage: { parentThreadId: "else", relationshipToParent: "fork", rootThreadId: "else" },
        }),
      ],
      orch,
      NOW,
    );
    expect(summary(rows)).toEqual([
      ["Agent parent", "agent", 0, "Done"],
      ["Agent broken", "agent", 1, "Failed"],
      ["Thread talk", "chat", 0, "Running"],
      ["Agent done", "agent", 0, "Done"],
    ]);
    expect(rows[2]?.meta).toBe("Chat · running since 12 min ago");
  });

  it("lists a side chat as a chat, which the tree leaves out", () => {
    const lineage = {
      parentThreadId: "orch",
      relationshipToParent: "subagent",
      rootThreadId: "orch",
      sideChat: true,
    };
    const rows = workRows(
      tree([agent("side", "orch", "completed", { lineage })]),
      [shell("side", { lineage })],
      orch,
      NOW,
    );
    expect(summary(rows)).toEqual([["Thread side", "chat", 0, "Finished"]]);
  });

  it("lists an agent on another machine, and one that has no thread", () => {
    const remote = { environmentId: "mac", threadId: "r", label: "Mac", title: "Build on the Mac" };
    const rows = workRows(
      tree(
        [],
        [task("t1", { remoteChild: remote }), task("t2", { title: "Search", status: "completed" })],
      ),
      [],
      orch,
      NOW,
    );
    expect(summary(rows)).toEqual([
      ["Build on the Mac", "agent", 0, "Running"],
      ["Search", "agent", 0, "Done"],
    ]);
    expect(rows[0]?.meta).toBe("Agent · on Mac · running since 12 min ago");
    expect(rows[0]?.thread).toEqual({ environmentId: "mac", threadId: "r" });
    expect(rows[1]?.thread).toBeNull();
  });

  it("folds finished agents away, except the ones an unfinished agent sits under", () => {
    const rows = workRows(
      tree([
        agent("old", "orch", "completed"),
        agent("old1", "old", "completed"),
        agent("done", "orch", "completed"),
        agent("under", "done", "completed"),
        agent("live", "under", "running"),
        agent("aside", "done", "completed"),
        agent("broken", "orch", "failed"),
      ]),
      [chat("talk")],
      orch,
      NOW,
    );
    const { listed, finished } = foldFinishedAgents(rows);
    const titles = (some: typeof rows) => some.map((row) => [row.title, row.depth]);
    expect(titles(listed)).toEqual([
      ["Agent broken", 0],
      ["Agent done", 0],
      ["Agent under", 1],
      ["Agent live", 2],
      ["Thread talk", 0],
    ]);
    expect(titles(finished).toSorted()).toEqual([
      ["Agent aside", 1],
      ["Agent old", 0],
      ["Agent old1", 1],
    ]);
  });

  it("says when an agent waits for the person", () => {
    const rows = workRows(
      tree([agent("a", "orch", "running", { pendingRuntimeRequest: { kind: "command" } })]),
      [],
      orch,
      NOW,
    );
    expect([rows[0]?.status, rows[0]?.word]).toEqual(["waiting", "Needs approval"]);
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
      () => "here",
    );
    expect([row.status, row.agents, row.lastReportAt]).toEqual([
      "working",
      2,
      "2026-12-06T11:54:00.000Z",
    ]);
  });
  it("keeps an offline child but ignores work running in another workspace", () => {
    const row = projectOrchestratorRow(
      project,
      "p1",
      [under("offline", "waiting"), under("moved", "running")],
      null,
      (_environment, id) => (id === "moved" ? "other" : "absent"),
    );
    expect([row.status, row.agents]).toEqual(["quiet", 1]);
  });
  it("is quiet with nothing running and no report yet", () => {
    const row = projectOrchestratorRow(project, "p1", [project], null, () => "here");
    expect([row.status, row.agents, row.lastReportAt]).toEqual(["quiet", 0, null]);
  });
});

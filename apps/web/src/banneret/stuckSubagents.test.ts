import { pendingSubagentRequestsByThread } from "@t3tools/client-runtime/state/threads";
import { describe, expect, it } from "vite-plus/test";

import { stuckSubagentBadge, stuckSubagentCounts } from "./stuckSubagents";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const top = { parentThreadId: null, relationshipToParent: null };
const under = (parentThreadId: string) => ({ parentThreadId, relationshipToParent: "subagent" });
const thread = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    environmentId: "desk",
    lineage: top,
    archivedAt: null,
    settledOverride: null,
    runtime: { status: "completed" },
    updatedAt: "2026-12-06T11:00:00.000Z",
    ...extra,
  }) as never;
const failed = { runtime: { status: "failed" } };

describe("stuckSubagentCounts", () => {
  it("counts children, grandchildren and delegated tasks on their top-level thread", () => {
    const counts = stuckSubagentCounts(
      [
        thread("parent"),
        thread("child", { lineage: under("parent"), ...failed }),
        thread("fine", { lineage: under("parent") }),
        thread("grandchild", { lineage: under("fine"), runtime: { status: "interrupted" } }),
        thread("remote", {
          environmentId: "mac",
          delegatedFrom: { environmentId: "desk", threadId: "parent", title: "Parent" },
          ...failed,
        }),
        // A launched thread that failed is its own row, not anyone's child.
        thread("launched", failed),
      ],
      NOW,
    );
    expect([...counts]).toEqual([["desk\u0000parent", 3]]);
  });

  it("carries a grandchild's failure on another machine up to the top-level thread", () => {
    const counts = stuckSubagentCounts(
      [
        thread("parent"),
        thread("child", { lineage: under("parent") }),
        // The child delegated to the Mac, and the task there started a subagent of its own.
        thread("remote", {
          environmentId: "mac",
          delegatedFrom: { environmentId: "desk", threadId: "child", title: "Child" },
        }),
        thread("deep", { environmentId: "mac", lineage: under("remote"), ...failed }),
      ],
      NOW,
    );
    expect([...counts]).toEqual([["desk\u0000parent", 1]]);
  });

  it("leaves out settled and day-old failures, and orphans", () => {
    const counts = stuckSubagentCounts(
      [
        thread("parent"),
        thread("settled", { lineage: under("parent"), settledOverride: "settled", ...failed }),
        thread("old", {
          lineage: under("parent"),
          updatedAt: "2026-12-05T11:00:00.000Z",
          ...failed,
        }),
        thread("orphan", {
          delegatedFrom: { environmentId: "gone", threadId: "x", title: "Gone" },
          ...failed,
        }),
      ],
      NOW,
    );
    expect(counts.size).toBe(0);
  });
});

describe("a subagent that waits for the person", () => {
  const shell = (id: string, parent: string | null, extra: Record<string, unknown> = {}) =>
    ({
      id,
      lineage: parent === null ? top : under(parent),
      creationSource: "mcp",
      status: "running",
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      ...extra,
    }) as never;
  const tree = [shell("parent", null), shell("child", "parent")];

  it("marks the top-level thread from a grandchild, not only its direct parent", () => {
    const requests = pendingSubagentRequestsByThread([
      ...tree,
      shell("grandchild", "child", { pendingRuntimeRequest: { kind: "command" } }),
    ]);
    expect(requests.get("parent" as never)).toBe("approval");
  });

  it("marks the top-level thread from a task a child delegated to another machine", () => {
    const requests = pendingSubagentRequestsByThread(tree, [
      { parentThreadId: "child" as never, request: "approval" },
    ]);
    expect(requests.get("parent" as never)).toBe("approval");
  });
});

describe("stuckSubagentBadge", () => {
  it.each([null, "working", "waiting", "preparing"])("shows over a thread that is %s", (status) =>
    expect(stuckSubagentBadge(status, 2)).toBe(2),
  );
  it.each(["approval", "input", "request", "limited", "failed"])(
    "gives way to a thread's own %s",
    (status) => expect(stuckSubagentBadge(status, 2)).toBe(0),
  );
});

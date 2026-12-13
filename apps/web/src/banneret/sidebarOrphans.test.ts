import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { describe, expect, it } from "vite-plus/test";

import { orphansNeedingPerson, sidebarSearchCandidates, withoutOrphans } from "./sidebarOrphans";

const top = { parentThreadId: null, relationshipToParent: null };
const under = (parentThreadId: string) => ({ parentThreadId, relationshipToParent: "subagent" });
const from = (environmentId: string, threadId: string) => ({
  environmentId,
  threadId,
  title: "Parent",
});
const thread = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    environmentId: "desk",
    lineage: top,
    archivedAt: null,
    settledOverride: null,
    runtime: { status: "idle" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    ...extra,
  }) as unknown as EnvironmentThreadShell;

const threads = [
  thread("parent"),
  // Started with t3_thread_launch or create_threads: top-level, with no parent of any kind.
  thread("launched", { delegatedFrom: null }),
  thread("child", { lineage: under("parent") }),
  thread("grandchild", { lineage: under("child") }),
  thread("remote", { delegatedFrom: from("mac", "there") }),
  thread("orphan", { delegatedFrom: from("unlinked", "gone") }),
  thread("asking", { delegatedFrom: from("unlinked", "gone"), hasPendingUserInput: true }),
  thread("failed", { delegatedFrom: from("unlinked", "gone"), runtime: { status: "failed" } }),
  thread("dealt-with", {
    delegatedFrom: from("unlinked", "gone"),
    runtime: { status: "failed" },
    settledOverride: "settled",
  }),
];
/** `remote` has its parent listed on the other machine; the rest of the delegated ones do not. */
const listedParent = new Set(["desk\u0000remote"]);
const ids = (some: ReadonlyArray<{ id: string }>) => some.map((one) => one.id);

describe("sidebar rows for subagents", () => {
  it("gives a row to top-level and launched threads only", () => {
    const rows = withoutOrphans(threads, listedParent).filter(
      (one) =>
        !isShownUnderParent(
          { environmentId: one.environmentId, threadId: one.id },
          one.lineage,
          listedParent,
        ),
    );
    expect(ids(rows)).toEqual(["parent", "launched"]);
  });

  it("respects a pin after a machine change without duplicating the agent in search or alerts", () => {
    const lead = thread("lead", {
      delegatedFrom: from("previous-machine", "main"),
      pinnedAt: "2026-12-13T17:00:00Z",
      hasPendingUserInput: true,
    });
    const rows = withoutOrphans([lead], listedParent);
    const list = partitionThreadList({
      threads: rows,
      delegatedUnderParent: listedParent,
      now: "2026-12-13T17:01:00Z",
    });
    expect(ids(list.pinnedThreads)).toEqual(["lead"]);
    expect(ids(sidebarSearchCandidates(rows, [lead], null))).toEqual(["lead"]);
    expect(orphansNeedingPerson([lead], listedParent, new Map())).toEqual([]);
    expect(withoutOrphans([{ ...lead, pinnedAt: null }], listedParent)).toEqual([]);
  });

  it("keeps the orphans that need the person", () => {
    expect(ids(orphansNeedingPerson(threads, listedParent, new Map()))).toEqual([
      "asking",
      "failed",
    ]);
  });

  it("lets a search find every agent, with or without a row", () => {
    const listed = threads.filter((one) => ["parent", "launched", "orphan"].includes(one.id));
    expect(ids(sidebarSearchCandidates(listed, threads, null)).toSorted()).toEqual(
      ids(threads).toSorted(),
    );
  });

  it("keeps an idle orphan that has a stuck subagent under it", () => {
    const stuck = new Map([["desk\u0000orphan", 1]]);
    expect(ids(orphansNeedingPerson(threads, listedParent, stuck))).toEqual([
      "orphan",
      "asking",
      "failed",
    ]);
  });
});

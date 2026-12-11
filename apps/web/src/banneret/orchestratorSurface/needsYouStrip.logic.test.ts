// Banneret Hub: the Needs you strip lists only what its orchestrator owns or raised.
import { expect, it } from "vite-plus/test";

import { stripItems } from "./needsYouStrip.logic";
import type { OpenItemSummary } from "./openItems";

const item = (id: string, extra: Partial<Record<keyof OpenItemSummary, unknown>> = {}) =>
  ({
    id,
    thread: "someone",
    role: "main",
    project: null,
    updatedAt: "2026-12-06T11:00:00.000Z",
    ...extra,
  }) as OpenItemSummary;

const all = [
  item("main"),
  item("main-about-billing", { project: "billing" }),
  item("billing", { role: "project", project: "billing" }),
  item("website", { role: "project", project: "website" }),
  item("raised-here", { role: "project", project: "website", thread: "orch" }),
];
const ids = (role: "main" | "project", projectId: string | null) =>
  stripItems(all, { role, projectId }, "orch" as never)
    .map((entry) => entry.id)
    .sort();

it("gives the main orchestrator the main role's items and those its thread raised", () => {
  expect(ids("main", null)).toEqual(["main", "main-about-billing", "raised-here"]);
});

it("gives a project orchestrator its project's items and those its thread raised", () => {
  expect(ids("project", "billing")).toEqual(["billing", "raised-here"]);
});

it("lists the newest change first", () => {
  const listed = stripItems(
    [item("older"), item("newer", { updatedAt: "2026-12-07T11:00:00.000Z" })],
    { role: "main", projectId: null },
    "orch" as never,
  );
  expect(listed.map((entry) => entry.id)).toEqual(["newer", "older"]);
});

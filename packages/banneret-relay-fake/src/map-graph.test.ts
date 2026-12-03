import { describe, expect, it } from "vite-plus/test";

import { mapGraph, resolveMapStatuses, type PlanItem } from "./map-graph.ts";
import type { StagePlan } from "./stage-plan.ts";

const item = (id: string, ...restsOn: string[]): PlanItem => ({
  id,
  title: id,
  stageId: "stage",
  restsOn,
});
const plan = (...items: PlanItem[]): StagePlan => ({
  version: 1,
  generatedAt: "2026-12-01T10:00:00Z",
  stages: [{ id: "stage", title: "Work", order: 0 }],
  items,
});

describe("build map graph", () => {
  it("propagates direct blockers in dependency order across plans", () => {
    const graph = mapGraph(
      new Map([
        ["reports", plan(item("end", "middle"), item("middle", "accounts:start"))],
        ["accounts", plan(item("start"))],
      ]),
    );
    expect(graph.malformed.size).toBe(0);
    const resolve = resolveMapStatuses(graph.order, (planId) => ({
      status: planId === "accounts" ? "needs_you" : "planned",
      statusWhy: "Initial status.",
    }));
    expect(resolve("reports", "middle")).toMatchObject({
      status: "blocked",
      blockedBy: ["accounts:start"],
    });
    expect(resolve("reports", "end")).toMatchObject({ status: "blocked", blockedBy: ["middle"] });
    expect(resolve("accounts", "start")?.status).toBe("needs_you");
  });

  it("marks the plan with a missing reference and makes its dependants partial", () => {
    const graph = mapGraph(
      new Map([
        ["broken", plan(item("b", "good:missing"))],
        ["waiting", plan(item("w", "broken:b"))],
        ["good", plan(item("g"))],
      ]),
    );
    expect([...graph.malformed.keys()]).toEqual(["broken"]);
    expect(graph.malformed.get("broken")).toContain("good:missing");
    expect([...graph.partial]).toEqual(["waiting"]);
    expect(graph.order.map(({ key }) => key)).toEqual(["waiting:w", "good:g"]);
  });

  it("marks every plan in a cycle, including a branch of the cycle", () => {
    const graph = mapGraph(
      new Map([
        ["a", plan(item("one", "b:two", "c:three"))],
        ["b", plan(item("two", "a:one"))],
        ["c", plan(item("three", "b:two"))],
        ["d", plan(item("four"))],
      ]),
    );
    expect([...graph.malformed.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(graph.order.map(({ key }) => key)).toEqual(["d:four"]);
  });

  it("keeps local ids containing a colon and removes duplicate references to a single item", () => {
    const graph = mapGraph(
      new Map([
        ["a", plan(item("other:one"), item("two", "other:one", "a:other:one"))],
        ["other", plan(item("one"))],
      ]),
    );
    const resolve = resolveMapStatuses(graph.order, (_planId, node) => ({
      status: node.id === "other:one" ? "needs_you" : "planned",
      statusWhy: "Initial status.",
    }));
    expect(resolve("a", "two")).toMatchObject({
      status: "blocked",
      restsOn: ["other:one"],
      blockedBy: ["other:one"],
    });
  });
});

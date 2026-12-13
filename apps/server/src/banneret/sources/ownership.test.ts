import { describe, expect, it } from "@effect/vitest";
import example from "../../../../../docs/banneret/relay-v1/examples/capabilities-workspace-plugins.json" with { type: "json" };
import { ownershipSnapshot, pluginVersionProblem } from "./ownership.ts";

describe("enrolled capabilities", () => {
  it("allows only a complete, matching member snapshot and rejects implicit conversion to legacy", () => {
    const before = ownershipSnapshot(example, "company member", null, example.me.id)!;
    expect(before.workspacePlugins).toHaveLength(4);
    for (const patch of [
      { me: { ...example.me, admission: "outside" } },
      { me: { id: example.me.id } },
      { me: undefined },
      { workspacePlugins: undefined },
      { workspacePlugins: null },
      {
        workspacePlugins: [
          { id: "thing", title: "Thing", view: { url: "http://example.invalid" } },
        ],
      },
      { sources: example.sources.map((s) => ({ ...s, token: "bad" })) },
      { sources: example.sources.map((s) => ({ ...s, check: undefined })) },
      { owners: { ...example.owners, tasks: { owner: "external", source: "acme-jira" } } },
    ])
      expect(
        ownershipSnapshot({ ...example, ...patch }, "company member", before, example.me.id),
      ).toBeUndefined();
    expect(ownershipSnapshot(example, "company member", before, "another")).toBeUndefined();
  });
  it("uses the final supported UTC day inclusively", () => {
    const mcp = {
      sourceId: "sample",
      contractVersion: 1,
      versionStatus: "retiring" as const,
      removalDate: "2026-12-12",
    };
    expect(pluginVersionProblem(mcp, "2026-12-12")).toBeUndefined();
    expect(pluginVersionProblem(mcp, "2026-12-13")).toContain("retired");
    expect(
      pluginVersionProblem({ sourceId: "sample", contractVersion: 2 }, "2026-12-12"),
    ).toContain("Unsupported");
  });
});

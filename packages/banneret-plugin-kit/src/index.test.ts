import { describe, expect, it } from "vite-plus/test";
import task from "../../../docs/banneret/relay-v1/examples/task.json" with { type: "json" };
import {
  capabilityTools,
  checkContractVersion,
  fakeHub,
  manifestSchema,
  parseWorkflow,
  tools,
  workflowSchema,
} from "./index.ts";

import { referenceSkills } from "./referenceSkills.fixture.ts";

describe("external plugin contract", () => {
  const config = {
    contractVersion: 1,
    source: "fixture",
    description: "Release playbooks",
    capabilities: ["skills"],
    auth: "service",
    toolPrefix: "fixture_",
  } as const;
  it("reads the same SKILL.md through both MCP entry points", async () => {
    const hub = fakeHub({ ...config, capabilities: [...config.capabilities] }, referenceSkills());
    const { skills } = await hub.call("skills_list", {});
    const skill = await hub.call("skills_get", { name: skills[0]!.name });
    expect(await hub.readSkill(skill.name)).toBe(skill.text);
    await expect(hub.call("skills_get", { name: "missing" })).rejects.toThrow();
    await expect(hub.call("tasks_list_boards", {})).rejects.toThrow();
  });
  it("requires a contract version and still ignores unknown manifest fields", () => {
    const { contractVersion: _, ...unversioned } = config;
    expect(manifestSchema.safeParse(unversioned).error?.issues).toMatchObject([
      { path: ["contractVersion"], message: expect.stringContaining("Set contractVersion") },
    ]);
    expect(manifestSchema.safeParse({ ...config, contractVersion: 0 }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...config, homepage: "https://example.org" }).success).toBe(
      true,
    );
  });
  it("accepts a deprecated version until its removal date, then refuses it", () => {
    const versions = [{ version: 1, removalDate: "2027-06-30" }, { version: 2 }];
    expect(checkContractVersion(1, "2027-06-30", versions).warning).toContain("2027-06-30");
    expect(checkContractVersion(1, "2027-07-01", versions).refused).toContain("2 to 2");
    expect(checkContractVersion(2, "2027-07-01", versions)).toEqual({});
  });
  it("requires task providers to disclose whether claims are atomic", () => {
    const manifest = { ...config, capabilities: ["tasks"] };
    expect(manifestSchema.safeParse(manifest).success).toBe(false);
    expect(manifestSchema.parse({ ...manifest, atomicClaim: false }).atomicClaim).toBe(false);
  });
  it.each(["ada.example", "ada_example"])("accepts the login %s on a task", (login) => {
    const card = { ...task, assignees: [{ id: "p_ada", login }] };
    expect(tools.tasks_read.output.safeParse(card).success).toBe(true);
  });
  it("preserves relay TaskRead fields while ignoring extensions", () => {
    expect(tools.tasks_read.output.parse({ ...task, task: { ...task.task, priority: 3 } })).toEqual(
      task,
    );
    expect(tools.tasks_read.output.safeParse({ ...task, assignees: ["ada"] }).success).toBe(false);
    const { preview: _preview, checked: _checked, ...card } = task;
    expect(tools.tasks_list_tasks.output.parse({ tasks: [card] })).toEqual({ tasks: [card] });
  });
  it("routes the company capabilities' tools by capability, prefix included", async () => {
    const called: string[] = [];
    const transport = {
      async callTool(name: string) {
        called.push(name);
        return name.endsWith("changes_approval")
          ? { structuredContent: { approvals: null } }
          : { structuredContent: { repositories: [], extra: 1 } };
      },
      async readResource() {
        return { contents: [] };
      },
    };
    const hub = fakeHub(
      { ...config, capabilities: ["changes", "repoAccess"], toolPrefix: "forge_" },
      transport,
    );
    expect(await hub.call("changes_approval", { changeId: "cr-1" })).toEqual({ approvals: null });
    expect(await hub.call("repoaccess_list", {})).toEqual({ repositories: [] });
    await expect(hub.call("identity_is_member", { personId: "p1" })).rejects.toThrow(
      "Missing capability: identity",
    );
    expect(called).toEqual(["forge_changes_approval", "forge_repoaccess_list"]);
    expect(manifestSchema.safeParse({ ...config, capabilities: ["repoaccess"] }).success).toBe(
      false,
    );
  });
  it("names repositories by path, nested groups included", () => {
    const can = tools.repoaccess_can_read.input;
    for (const repository of ["fixture/app", "group/subgroup/project"])
      expect(can.safeParse({ personId: "p1", repository }).success).toBe(true);
    for (const repository of ["app", "fixture/../app", "fixture/app/", "https://x/fixture/app"])
      expect(can.safeParse({ personId: "p1", repository }).success).toBe(false);
  });
  it("lists every published tool under exactly one capability", () => {
    const listed = Object.values(capabilityTools).flatMap((names) => [
      ...names.required,
      ...names.optional,
    ]);
    expect(listed.toSorted()).toEqual(Object.keys(tools).toSorted());
    expect(capabilityTools.repoAccess.optional).toEqual([
      "repoaccess_is_private",
      "repoaccess_grant",
      "repoaccess_revoke",
    ]);
    expect(capabilityTools.search).toEqual({ required: ["search_query"], optional: [] });
  });
  it.each([
    ["x", true],
    ["🧪".repeat(80), true],
    ["🧪".repeat(81), false],
    ["", false],
    ["  ", false],
    ["  Waiting on vendor  ", true],
    ["a\nb", false],
    ["a\rb", false],
    ["a\u2028b", false],
    ["a\u2029b", false],
  ])("validates the release reason label %j", (label, valid) => {
    const workflow = {
      release: { reasons: [{ id: "waiting_on_vendor", label, freeToContinueDefault: true }] },
    };
    const result = workflowSchema.safeParse(workflow);
    expect(result.success).toBe(valid);
    if (result.success) expect(result.data).toEqual(workflow);
  });

  it("reads the workflow document alone or inline in a capabilities response", () => {
    const workflow = {
      release: {
        reasons: [{ id: "waiting_on_vendor", label: "Vendor", freeToContinueDefault: true }],
      },
    };
    expect(parseWorkflow(workflow)).toEqual(workflow);
    expect(parseWorkflow({ displayName: "Example Company", workflow })).toEqual(workflow);
  });

  it("accepts a pause label of 50 code points", () => {
    const workflow = { leases: { labels: { paused: ` ${"🧪".repeat(48)} ` } } };
    expect(workflowSchema.parse(workflow)).toEqual(workflow);
  });

  it.each([".", "..", " .. ", "/", "on/hold", "x".repeat(51), "on\u2028hold"])(
    "rejects an invalid pause label %j",
    (paused) => {
      expect(workflowSchema.safeParse({ leases: { labels: { paused } } }).success).toBe(false);
    },
  );

  it("discards attempted confirmation and resolution fields", () => {
    const proposal = {
      key: "deploy",
      scope: "project",
      kind: "project",
      source: "README",
      why: "Keep releases consistent.",
      text: "Run checks first.",
    };
    expect(tools.banneret_memory_propose.input.parse({ ...proposal, confirmed: true })).toEqual(
      proposal,
    );
    const result = (trust: string) => ({
      data: JSON.stringify({ ...proposal, trust, useCount: 0 }),
    });
    expect(tools.banneret_memory_propose.output.safeParse(result("proposed")).success).toBe(true);
    expect(tools.banneret_memory_propose.output.safeParse(result("confirmed")).success).toBe(false);
    expect(tools.banneret_memory_flag.output.safeParse(result("disputed")).success).toBe(true);
    expect(tools.banneret_memory_flag.output.safeParse(result("confirmed")).success).toBe(false);
    expect(
      tools.banneret_memory_flag.input.parse({ key: "deploy", reason: "Outdated", resolve: true }),
    ).toEqual({ key: "deploy", reason: "Outdated" });
  });
});

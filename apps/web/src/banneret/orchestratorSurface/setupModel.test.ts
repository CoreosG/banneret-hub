import { expect, it } from "vite-plus/test";
import type { SetupAccess, SetupMachine, SetupRule } from "@t3tools/contracts";

import {
  accessMeta,
  accessSummary,
  machineMeta,
  machinesSummary,
  removalWords,
  rulesSummary,
  setupProblemWord,
  sourcesOf,
} from "./setupModel";

const NOW = Date.parse("2026-12-06T10:00:00.000Z");
const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();
const machine = (patch: Partial<SetupMachine>): SetupMachine => ({
  id: "m",
  name: "Machine",
  group: "own",
  online: true,
  offlineSince: null,
  loadPercent: null,
  diskPercent: null,
  warning: null,
  ...patch,
});
const link = (patch: Partial<SetupAccess>): SetupAccess => ({
  direction: "reach",
  ref: { type: "link", environmentId: "e" as never },
  title: "Laptop",
  access: "full-access",
  expiresAt: hours(24 * 12),
  state: "active",
  ...patch,
});

it("says when an offline machine was last heard, and counts the machines online", () => {
  expect(machineMeta(machine({}), NOW)).toBe("");
  expect(machineMeta(machine({ online: false, offlineSince: hours(-2) }), NOW)).toBe(
    "Offline since 2 h ago",
  );
  expect(machineMeta(machine({ online: false }), NOW)).toBe("Offline");
  expect(machinesSummary([machine({}), machine({ online: false })])).toEqual({
    text: "1 of 2 online",
    warn: true,
  });
  expect(machinesSummary([machine({ diskPercent: 93 })]).warn).toBe(true);
  expect(machinesSummary([machine({ loadPercent: 30, diskPercent: 40 })]).warn).toBe(false);
});

it("words a link by its access and expiry, and a grant by what the server holds of it", () => {
  expect(accessMeta(link({}), NOW)).toBe("Full access · expires in 12 days");
  expect(accessMeta(link({ state: "expired", expiresAt: hours(-48) }), NOW)).toBe(
    "Full access · expired 2 days ago",
  );
  expect(accessMeta(link({ state: "unreachable", access: "approval-required" }), NOW)).toBe(
    "Approval required · can't be reached now · expires in 12 days",
  );
  expect(accessMeta(link({ direction: "reached", access: null, expiresAt: null }), NOW)).toBe(
    "Can reach this workspace · no expiry",
  );
  expect(accessSummary([link({}), link({ state: "expired" })])).toEqual({
    text: "1 expired",
    warn: true,
  });
  expect(accessSummary([link({})])).toEqual({ text: "", warn: false });
});

it("lists only the sources the rules come from, and counts the company's", () => {
  const rule = (source: SetupRule["source"]): SetupRule => ({
    title: source,
    description: "",
    source,
    skill: true,
    locked: source === "Company",
  });
  expect(sourcesOf([rule("Built-in"), rule("Company"), rule("Built-in")])).toEqual([
    "Company",
    "Built-in",
  ]);
  expect(rulesSummary([rule("Company"), rule("Project")])).toBe("1 set by Company workspace");
  expect(rulesSummary([rule("Project")])).toBe("");
});

it("explains a refusal in plain words", () => {
  expect(setupProblemWord("not_person", undefined)).toMatch(/Only you/);
  expect(setupProblemWord("not_found", undefined)).toMatch(/already gone/);
  expect(setupProblemWord("other", "Broken")).toBe("Broken");
});

it("says exactly what removing a link or a grant takes away", () => {
  expect(removalWords(link({}))).toBe(
    "This removes the link to Laptop. This machine will no longer reach it.",
  );
  expect(
    removalWords(
      link({ direction: "reached", ref: { type: "grant", linkId: "l", threadId: "t" as never } }),
    ),
  ).toBe("This removes the grant for Laptop. It will no longer reach this workspace.");
});

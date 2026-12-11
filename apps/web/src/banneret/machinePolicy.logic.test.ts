import { expect, it } from "vite-plus/test";

import { machinePolicyRow, policyRefusal } from "./machinePolicy.logic";

const other = { thisMachine: false, connected: false };
const mine = { thisMachine: true, connected: true };

it("says nothing without a company policy, or when every machine is current", () => {
  expect(machinePolicyRow(mine, undefined)).toBeUndefined();
  expect(machinePolicyRow(other, undefined)).toBeUndefined();
  expect(machinePolicyRow(mine, { state: "current" })).toBeUndefined();
});

it("marks another machine the relay says is behind", () => {
  expect(machinePolicyRow({ ...other, policyOutdated: true }, { state: "current" })).toEqual({
    status: "outdated",
    thisMachine: false,
    offline: true,
  });
  expect(
    machinePolicyRow({ ...other, connected: true, policyOutdated: true }, undefined),
  ).toMatchObject({ offline: false });
});

it("calls no other machine offline while the relay's list is out of date", () => {
  expect(machinePolicyRow({ ...other, policyOutdated: true }, undefined, true)).toEqual({
    status: "outdated",
    thisMachine: false,
    offline: false,
  });
});

it("goes by what this machine says about itself, not the relay", () => {
  // It joined without the company's key, so it enforces nothing and nothing is blocked.
  expect(machinePolicyRow({ ...mine, policyOutdated: true }, undefined)).toBeUndefined();
  expect(machinePolicyRow(mine, { state: "outdated" })).toEqual({
    status: "outdated",
    thisMachine: true,
    offline: false,
  });
});

it.each([
  ["bad_signature", "signature"],
  ["unsupported", "appTooOld"],
  ["older_revision", "older"],
] as const)("says why this machine refused a policy: %s", (refusal, shown) => {
  expect(machinePolicyRow(mine, { state: "refused", refusal })).toEqual({
    status: "refused",
    refusal: shown,
  });
  expect(policyRefusal({ state: "refused", refusal })).toBe(shown);
});

it("drops a removed machine's mark", () => {
  expect(
    machinePolicyRow(
      { ...other, policyOutdated: true, revokedAt: "2030-01-01T00:00:00Z" },
      undefined,
    ),
  ).toBeUndefined();
});

import { expect, it } from "vite-plus/test";
import { makeMemoryScan, scanMemory } from "../memory/files.ts";
import { builtInSecrets, compileSecretPatterns } from "./secretScan.ts";

const synthetic = ["xox", "b-", "FAKE".repeat(4)].join("");

it("scans nested message fields and masks the same built-in matches", () => {
  expect(builtInSecrets.has({ card: { fields: [{ value: synthetic }] } })).toBe(true);
  expect(builtInSecrets.redact("See " + synthetic + " for details.")).toBe(
    "See [redacted] for details.",
  );
});

it("uses the supplied list as a replacement, including an empty list", () => {
  const pattern = ["fixture", "-", "[0-9]{4}"].join("");
  const company = compileSecretPatterns([{ id: "fixture", pattern, ignoreCase: true }]);
  const companyFixture = ["FIXTURE", "0000"].join("-");
  expect(company.has(companyFixture)).toBe(true);
  expect(() => makeMemoryScan(company)(companyFixture)).toThrow(/note appears to contain a token/);
  expect(() => makeMemoryScan(company)(synthetic)).not.toThrow();
  expect(() => scanMemory(synthetic)).toThrow(/note appears to contain a token/);
  expect(company.has(synthetic)).toBe(false);
  expect(compileSecretPatterns([]).has(synthetic)).toBe(false);
});

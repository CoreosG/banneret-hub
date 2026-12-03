import { expect, it } from "vite-plus/test";
import { makeMemoryScan, scanMemory } from "../memory/files.ts";
import { builtInSecrets, compileSecretPatterns } from "./secretScan.ts";

const synthetic = ["xox", "b-", "FAKE".repeat(4)].join("");

it("scans nested message fields and masks the same built-in matches", () => {
  expect(builtInSecrets.has({ card: { fields: [{ value: synthetic }] } })).toBe(true);
  expect(builtInSecrets.redactAll(["See " + synthetic + " for details."])?.[0]).toBe(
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

it("rejects pattern lists above the cap", () => {
  const pattern = { id: "fixture", pattern: "test", ignoreCase: false };
  expect(() => compileSecretPatterns(Array.from({ length: 257 }, () => pattern))).toThrow();
});

it("refuses when the combined match ranges exceed the budget", () => {
  const scan = compileSecretPatterns([
    { id: "first", pattern: "A", ignoreCase: false },
    { id: "second", pattern: "A+", ignoreCase: false },
  ]);
  expect(scan.redactAll(["keep " + "A".repeat(4095)])?.[0]).toMatch(/^keep /);
  expect(scan.redactAll(["keep " + "A".repeat(4096)])).toBeUndefined();
  expect(scan.redactAll(["A".repeat(3000), "A".repeat(2000)])).toBeUndefined();
});

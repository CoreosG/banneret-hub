import { describe, expect, it } from "vite-plus/test";

import { proposalTarget, providerName } from "./labels.logic";

describe("setup sync labels", () => {
  it("names a built-in provider, and an added one by its id", () => {
    expect(["claudeCode", "codex", "cursor", "example"].map(providerName)).toEqual([
      "Claude Code",
      "Codex",
      "Cursor",
      "example",
    ]);
  });

  it("asks for a proposal for the provider the item is missing from", () => {
    expect(proposalTarget("claudeCode", "Work account")).toBe("Work account");
    expect(proposalTarget("codex", "Work account")).toBe("Work account");
    // Another agent writes the proposal for these, so its instance name would be wrong.
    expect(proposalTarget("cursor", "Work account")).toBe("Cursor");
    expect(proposalTarget("example", "Work account")).toBe("example");
  });
});

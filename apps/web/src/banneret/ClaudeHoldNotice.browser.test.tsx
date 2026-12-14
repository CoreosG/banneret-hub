import { expect, it } from "vite-plus/test";
import { claudeHoldText } from "./useWorkspaceClaude";

it("names the matching Claude account only when the executing machine identifies it", () => {
  const entries = ["first", "second"].map((instanceId) => ({ instanceId, displayName: "Studio" }));
  const preview = { hold: "Select the workspace account.", reselect: "first" };
  expect(claudeHoldText(preview, entries)).toContain("Studio · first");
  expect(claudeHoldText(preview, entries.slice(0, 1))).toContain("uses Studio.");
  expect(claudeHoldText(preview, [])).toBe(preview.hold);
  expect(claudeHoldText({ hold: "Check sign-in." }, entries)).toBe("Check sign-in.");
  expect(claudeHoldText(undefined, entries)).toBeUndefined();
});

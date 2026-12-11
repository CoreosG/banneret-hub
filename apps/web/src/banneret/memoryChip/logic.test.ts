import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { budget, entry, LIMITS, models } from "./fixtures.testkit";
import {
  addModelChoices,
  barShape,
  boxLabel,
  budgetLabel,
  budgetNote,
  budgetParts,
  compactBudgetLabel,
  fallbackLine,
  idleMinutesFrom,
  inputs,
  moveDown,
  noteFadeFrom,
  percentLabel,
  problemText,
  roundupModeText,
  shippedAnswering,
  shippedModels,
  tokensLabel,
  waitingLine,
} from "./logic";

it("writes tokens short and shares plainly", () => {
  expect([850, 1000, 7800, 12_400, 200_000].map(tokensLabel)).toEqual([
    "850",
    "1k",
    "7.8k",
    "12.4k",
    "200k",
  ]);
  expect([0.4, 3.9, 12.2].map(percentLabel)).toEqual(["0.4%", "4%", "12%"]);
});

it("words the chip with tokens and the share, and only tokens without a window", () => {
  expect(budgetLabel(budget(), LIMITS)).toBe("Memory: 7.8k tokens/turn (4% of 10% limit)");
  expect(compactBudgetLabel(budget(), LIMITS)).toBe("Memory 4% / 10%");
  const unknown = budget({ window: null, percent: null });
  expect(budgetLabel(unknown, LIMITS)).toBe("Memory: 7.8k tokens/turn");
  expect(compactBudgetLabel(unknown, LIMITS)).toBe("Memory 7.8k");
});

it("draws the bar to the index-only limit with the warning mark where the limit says", () => {
  expect(barShape(budget({ percent: 3.9 }), LIMITS)).toEqual({ fill: 39, warnAt: 50 });
  expect(barShape(budget({ percent: 25 }), LIMITS).fill).toBe(100);
  expect(barShape(budget({ percent: null }), LIMITS).fill).toBe(0);
  expect(barShape(budget(), { warnPercent: 3, indexOnlyPercent: 12 }).warnAt).toBe(25);
});

it("says what each state means with the limits in force", () => {
  expect(budgetNote("ok", LIMITS)).toMatch(/Fine\. Memory warns at 5%/);
  expect(budgetNote("warn", LIMITS)).toMatch(/Over the 5% warning\. Past 10%/);
  expect(budgetNote("indexOnly", LIMITS)).toMatch(/Over 10%\. Only note titles/);
});

it("lists the parts largest first", () => {
  expect(budgetParts(budget()).map((part) => part.key)).toEqual([
    "summary",
    "index",
    "rules",
    "paths",
  ]);
});

it("moves an entry down without leaving the list", () => {
  const list = ["a", "b", "c"];
  expect(moveDown(list, 0)).toEqual(["b", "a", "c"]);
  expect(moveDown(list, 2)).toBe(list);
  expect(moveDown(list, -1)).toBe(list);
});

it("sends only what the person chose, not the status the server added", () => {
  expect(inputs([entry("codex-a", "gpt-5.5-mini", { status: "active" })])).toEqual([
    { instanceId: "codex-a", model: "gpt-5.5-mini" },
  ]);
});

it("names the last fallback from entry names", () => {
  const view = models();
  const name = (id: string) => view.entries.find((e) => e.id === id)?.model ?? id;
  expect(fallbackLine(view.lastFallback!, name)).toBe(
    "claude-haiku-5-5: was over its limit. gpt-5.5-mini took over.",
  );
  expect(fallbackLine({ ...view.lastFallback!, to: null }, name)).toMatch(
    /No entry could take over/,
  );
});

it("turns a refusal into plain words", () => {
  expect(
    problemText("unavailable", "Only a person can change memory, from their own device."),
  ).toMatch(/Only a person/);
  expect(problemText("invalid", "The warning limit must be lower.")).toBe(
    "The warning limit must be lower.",
  );
  expect(problemText(undefined, undefined)).toBe("Could not save. Try again.");
});

it("labels roundup modes, boxes and the waiting count", () => {
  expect(roundupModeText("onOpen")).toBe("When I open the main chat");
  expect(boxLabel("project")).toBe("Project");
  expect(boxLabel("Elsewhere")).toBe("Elsewhere");
  expect(waitingLine(1)).toBe("1 note waits in To review");
  expect(waitingLine(3)).toBe("3 notes wait in To review");
});

it("says index only when the cost could not be measured, never a number under the limit", () => {
  const unmeasured = budget({
    measured: false,
    tokens: 0,
    window: null,
    percent: null,
    state: "indexOnly",
  });
  expect(budgetLabel(unmeasured, LIMITS)).toBe("Memory: index only");
  expect(compactBudgetLabel(unmeasured, LIMITS)).toBe("Memory: index only");
  expect(budgetNote("indexOnly", LIMITS, false)).toMatch(/could not be worked out/);
});

it("accepts only fade days and idle minutes the server would keep", () => {
  const typed = {
    staleDays: "45",
    archiveDays: "90",
    skillStaleDays: "90",
    skillArchiveDays: "180",
  };
  expect(noteFadeFrom(typed)).toEqual({
    staleDays: 45,
    archiveDays: 90,
    skillStaleDays: 90,
    skillArchiveDays: 180,
  });
  // Archived before stale, not a whole number, empty.
  for (const bad of [{ archiveDays: "45" }, { skillStaleDays: "1.5" }, { staleDays: "" }])
    expect(noteFadeFrom({ ...typed, ...bad })).toBeNull();
  expect(["5", "30", "10080"].map(idleMinutesFrom)).toEqual([5, 30, 10080]);
  expect(["4", "10081", ""].map(idleMinutesFrom)).toEqual([null, null, null]);
});

const provider = (
  id: string,
  driver: string,
  extra: { enabled?: boolean; installed?: boolean; models?: ReadonlyArray<[string, string]> } = {},
) => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(driver),
  displayName: id,
  enabled: extra.enabled ?? true,
  installed: extra.installed ?? true,
  models: (extra.models ?? []).map(([slug, name]) => ({
    slug,
    name,
    isCustom: false,
    capabilities: null,
  })),
});
const small = (driver: string) =>
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make(driver)]!;

it("names the shipped model of each provider that is on", () => {
  const shipped = shippedModels([
    provider("Claude", "claudeAgent", { models: [[small("claudeAgent"), "Haiku"]] }),
    // Its model list has not arrived, so the model is named by its id.
    provider("Codex", "codex"),
    provider("Ollama", "ollama"),
    provider("Off", "codex", { enabled: false }),
    provider("Missing", "cursor", { installed: false }),
  ]);
  expect(shipped.map(({ provider, model }) => [provider, model])).toEqual([
    ["Claude", "Haiku"],
    ["Codex", small("codex")],
    ["Ollama", null],
  ]);
  expect(shippedAnswering(shipped)).toBe("The chat provider's small model");
  expect(shippedAnswering(shipped.slice(0, 1))).toBe("Haiku");
  expect(shippedAnswering(shipped.slice(2))).toBe("No model");
});

it("offers the enabled model APIs in Add model, apart from the providers", () => {
  const choices = addModelChoices(
    [
      provider("claude", "claudeAgent"),
      provider("signed-out", "codex", { installed: false }),
      provider("openrouter", "openrouter"),
      provider("paused-api", "openai", { enabled: false }),
    ],
    { openrouter: {}, "paused-api": {} },
  );
  expect(choices.providers.map((entry) => entry.instanceId)).toEqual(["claude"]);
  expect(choices.modelApis.map((entry) => entry.instanceId)).toEqual(["openrouter"]);
});

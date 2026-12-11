// Made-up sample data for the memory chip tests. Tokens and percentages only.
import type {
  EnvironmentId,
  MemoryBudgetLimits,
  MemoryBudgetResult,
  MemoryBudgetView,
  MemoryLearningSettings,
  MemoryModelEntry,
  MemoryModelsView,
  MemoryRoundupView,
} from "@t3tools/contracts";

export const ENVIRONMENT = "environment-test" as EnvironmentId;
export const LIMITS: MemoryBudgetLimits = { warnPercent: 5, indexOnlyPercent: 10 };

export const budget = (change: Partial<MemoryBudgetView> = {}): MemoryBudgetView => ({
  measured: true,
  tokens: 7800,
  window: 200_000,
  percent: 3.9,
  state: "ok",
  parts: { rules: 900, index: 2400, summary: 3800, paths: 700 },
  ...change,
});

export const budgetResult = (change: Partial<MemoryBudgetResult> = {}): MemoryBudgetResult => ({
  person: true,
  budget: budget(),
  limits: LIMITS,
  ceiling: null,
  ...change,
});

export const entry = (
  instanceId: string,
  model: string,
  change: Partial<MemoryModelEntry> = {},
): MemoryModelEntry => ({
  id: `${instanceId}:${model}`,
  instanceId: instanceId as never,
  model,
  local: false,
  status: "standby",
  reason: null,
  ...change,
});

export const models = (change: Partial<MemoryModelsView> = {}): MemoryModelsView => ({
  person: true,
  entries: [
    entry("claude-a", "claude-haiku-5-5", {
      status: "unavailable",
      reason: "Over its usage limit until 14:00.",
    }),
    entry("codex-a", "gpt-5.5-mini", { status: "active" }),
    entry("ollama-a", "llama-small", { local: true }),
  ],
  sameProviderOnly: false,
  active: "codex-a:gpt-5.5-mini",
  lastFallback: {
    at: "2026-12-05T09:12:00.000Z",
    from: "claude-a:claude-haiku-5-5",
    to: "codex-a:gpt-5.5-mini",
    reason: "was over its limit",
  },
  warning: null,
  ...change,
});

export const roundup = (change: Partial<MemoryRoundupView> = {}): MemoryRoundupView => ({
  person: true,
  mode: "daily",
  due: true,
  count: 2,
  items: [
    {
      key: "n1",
      text: "Run the migration check before editing anything under migrations/.",
      box: "project",
      why: "Came up in two chats.",
    },
    {
      key: "n2",
      text: "Keep summaries in plain English, decision first.",
      box: "personal",
      why: "You said it twice.",
    },
  ],
  ...change,
});

/** What ships: idle learning off, and the default fade days. */
export const learning = (change: Partial<MemoryLearningSettings> = {}): MemoryLearningSettings => ({
  idleLearning: false,
  idleMinutes: 30,
  captureOff: false,
  fade: { staleDays: 45, archiveDays: 90, skillStaleDays: 90, skillArchiveDays: 180 },
  ...change,
});

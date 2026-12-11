// Banneret Hub: the words and numbers behind the memory chip, the memory models list, the roundup and the
// learning settings (docs/hub/prd/PRD-MEM-memory-parity.md, S14-S19, S27, S34, S36, S37). Never money.
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  type MemoryBudgetLimits,
  type MemoryBudgetView,
  type MemoryModelEntry,
  type MemoryModelInput,
  type MemoryModelsView,
  type MemoryNoteFade,
  type MemoryRoundupMode,
  type ServerProvider,
} from "@t3tools/contracts";

/** 7800 reads "7.8k", 850 reads "850". */
export function tokensLabel(tokens: number) {
  if (tokens < 1000) return String(tokens);
  const thousands = Math.round(tokens / 100) / 10;
  return `${Number.isInteger(thousands) ? thousands.toFixed(0) : thousands.toFixed(1)}k`;
}

/** A share to whole numbers when it is large, one decimal when it is small ("0.4%"). */
export function percentLabel(percent: number) {
  return `${percent >= 1 ? Math.round(percent) : Math.round(percent * 10) / 10}%`;
}

/** The chip's text: "Memory: 7.8k tokens/turn (4%)". Without a window only the tokens show. */
export function budgetLabel(budget: MemoryBudgetView, limits: MemoryBudgetLimits) {
  if (!budget.measured) return "Memory: index only";
  const tokens = `Memory: ${tokensLabel(budget.tokens)} tokens/turn`;
  return budget.percent === null
    ? tokens
    : `${tokens} (${percentLabel(budget.percent)} of ${limits.indexOnlyPercent}% limit)`;
}

/** The short form for a narrow composer. */
export function compactBudgetLabel(budget: MemoryBudgetView, limits: MemoryBudgetLimits) {
  if (!budget.measured) return "Memory: index only";
  return budget.percent === null
    ? `Memory ${tokensLabel(budget.tokens)}`
    : `Memory ${percentLabel(budget.percent)} / ${limits.indexOnlyPercent}%`;
}

/** Where the bar fills to and where its two marks sit, as shares of the bar. The bar ends at the index-only limit. */
export function barShape(budget: MemoryBudgetView, limits: MemoryBudgetLimits) {
  const scale = limits.indexOnlyPercent;
  const fill = budget.percent === null ? 0 : Math.min(budget.percent / scale, 1) * 100;
  return { fill, warnAt: (limits.warnPercent / scale) * 100 };
}

/** What the state means for the person, in one sentence. */
export function budgetNote(
  state: MemoryBudgetView["state"],
  limits: MemoryBudgetLimits,
  measured = true,
) {
  if (!measured)
    return "Memory's cost could not be worked out, so only note titles are sent until it can.";
  const { warnPercent, indexOnlyPercent } = limits;
  if (state === "indexOnly")
    return `Over ${indexOnlyPercent}%. Only note titles are sent now, not the chat summary or path notes.`;
  if (state === "warn")
    return `Over the ${warnPercent}% warning. Past ${indexOnlyPercent}%, only note titles are sent.`;
  return `Fine. Memory warns at ${warnPercent}%. Past ${indexOnlyPercent}%, only note titles are sent.`;
}

const BUDGET_PARTS: ReadonlyArray<{
  readonly key: keyof MemoryBudgetView["parts"];
  readonly label: string;
  readonly hint: string;
}> = [
  { key: "rules", label: "Rules", hint: "Standing rules for this chat" },
  { key: "index", label: "Note titles", hint: "The index of notes it can open" },
  { key: "summary", label: "Chat summary", hint: "A running summary of this chat" },
  { key: "paths", label: "Path notes", hint: "Notes for the files being touched" },
];

/** The parts memory is sending now, largest first, with the ones that send nothing last. */
export function budgetParts(budget: MemoryBudgetView) {
  return BUDGET_PARTS.map((part) => ({ ...part, tokens: budget.parts[part.key] })).toSorted(
    (a, b) => b.tokens - a.tokens,
  );
}

/** A server refusal in plain words. */
export function problemText(reason: string | undefined, detail: string | undefined) {
  if (reason === "unavailable") return "Only a person can change this, from their own device.";
  if (reason === "invalid" && detail) return detail;
  return "Could not save. Try again.";
}

export const moveDown = <T>(list: ReadonlyArray<T>, index: number) =>
  index < 0 || index >= list.length - 1
    ? list
    : list.map((entry, at) =>
        at === index ? list[index + 1]! : at === index + 1 ? list[index]! : entry,
      );

/** The list as the server takes it: only what the person chose. */
export const inputs = (entries: ReadonlyArray<MemoryModelInput>): MemoryModelInput[] =>
  entries.map(({ instanceId, model }) => ({ instanceId, model }));

const STATUS_WORD: Record<MemoryModelEntry["status"], string> = {
  active: "Answering now",
  standby: "Next in line",
  unavailable: "Unavailable",
  skipped: "Skipped",
};
export const statusWord = (status: MemoryModelEntry["status"]) => STATUS_WORD[status];

type Provider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName" | "enabled" | "installed" | "models"
>;

const isOn = (provider: Provider) => provider.enabled && provider.installed;

/**
 * The shipped entry for each provider, which runs while the list is empty: the provider's small text
 * model, from the same table the server reads. Null when it has none, so its chats get no memory work.
 */
export function shippedModels(providers: ReadonlyArray<Provider>) {
  return providers.filter(isOn).map((provider) => {
    const slug = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
    return {
      instanceId: provider.instanceId,
      provider: provider.displayName ?? provider.driver,
      model:
        slug === undefined
          ? null
          : (provider.models.find((model) => model.slug === slug)?.name ?? slug),
    };
  });
}

/** Who answers while the list is empty: the one shipped model, or each chat's provider's own. */
export function shippedAnswering(shipped: ReturnType<typeof shippedModels>) {
  const [first, ...others] = new Set(shipped.flatMap(({ model }) => model ?? []));
  if (first === undefined) return "No model";
  return others.length === 0 ? first : "The chat provider's small model";
}

/**
 * What Add model offers: the providers that are on, and apart from them the enabled model APIs from
 * Settings → Providers. `targets` holds both; a model API is one whose id is in `modelApis`.
 */
export function addModelChoices<T extends Provider>(
  targets: ReadonlyArray<T>,
  modelApis: Readonly<Record<string, unknown>>,
) {
  const on = targets.filter(isOn);
  return {
    providers: on.filter((target) => !Object.hasOwn(modelApis, target.instanceId)),
    modelApis: on.filter((target) => Object.hasOwn(modelApis, target.instanceId)),
  };
}

/** What memory work the list does, in the words the person knows. */
export const MEMORY_WORK = [
  "Chat summaries",
  "Rule reminders",
  "Contradiction checks",
  "Sorting and merging proposals",
  "Stale-note checks",
  "Learning from idle chats",
  "Memory warnings",
] as const;

export function fallbackLine(
  last: NonNullable<MemoryModelsView["lastFallback"]>,
  nameOf: (id: string) => string,
) {
  return last.to === null
    ? `${nameOf(last.from)}: ${last.reason}. No entry could take over.`
    : `${nameOf(last.from)}: ${last.reason}. ${nameOf(last.to)} took over.`;
}

export const ROUNDUP_CHOICES: ReadonlyArray<{
  readonly value: MemoryRoundupMode;
  readonly label: string;
}> = [
  { value: "off", label: "Off" },
  { value: "daily", label: "Once a day" },
  { value: "onOpen", label: "When I open the main chat" },
];

export const roundupModeText = (mode: MemoryRoundupMode) =>
  ROUNDUP_CHOICES.find((choice) => choice.value === mode)!.label;

const BOX_LABELS: Record<string, string> = {
  chat: "This chat",
  thread: "This chat",
  project: "Project",
  workspace: "Workspace",
  personal: "Personal",
};
/** A note's box in the words of the chip's four boxes. */
export const boxLabel = (box: string) => BOX_LABELS[box.toLowerCase()] ?? box;

export const waitingLine = (count: number) =>
  `${count} ${count === 1 ? "note waits" : "notes wait"} in To review`;

export const FADE_FIELDS: ReadonlyArray<{
  readonly key: keyof MemoryNoteFade;
  readonly label: string;
}> = [
  { key: "staleDays", label: "Notes: stale after (days)" },
  { key: "archiveDays", label: "Notes: archived after (days)" },
  { key: "skillStaleDays", label: "Skills: stale after (days)" },
  { key: "skillArchiveDays", label: "Skills: archived after (days)" },
];

const wholeWithin = (text: string, least: number, most: number) => {
  const value = Number(text);
  return Number.isInteger(value) && value >= least && value <= most ? value : null;
};

export const idleMinutesFrom = (text: string) => wholeWithin(text, 5, 10080);

/** The typed days, or null when the server would refuse them. */
export function noteFadeFrom(draft: Record<keyof MemoryNoteFade, string>): MemoryNoteFade | null {
  const days = (key: keyof MemoryNoteFade) => wholeWithin(draft[key], 1, 36500);
  const staleDays = days("staleDays");
  const archiveDays = days("archiveDays");
  const skillStaleDays = days("skillStaleDays");
  const skillArchiveDays = days("skillArchiveDays");
  if (!staleDays || !archiveDays || !skillStaleDays || !skillArchiveDays) return null;
  if (staleDays >= archiveDays || skillStaleDays >= skillArchiveDays) return null;
  return { staleDays, archiveDays, skillStaleDays, skillArchiveDays };
}

export const fadeText = (fade: MemoryNoteFade) =>
  `Notes are stale after ${fade.staleDays} days and archived after ${fade.archiveDays}. Skills: ${fade.skillStaleDays} and ${fade.skillArchiveDays}.`;

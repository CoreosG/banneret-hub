// Banneret Hub: what the usage guard UI shows, as pure functions of the guard's status. Percentages
// only: no money figure appears anywhere here.
import type {
  ModelSelection,
  UsageGuardAccountView,
  UsageGuardStatus,
  UsageGuardWorkspaceSettings,
  UsageGuardWorkspaceView,
  UsageSwitchOptions,
  UsageThresholdKind,
  UsageThresholds,
} from "@t3tools/contracts";

export type ChipKind = "warn" | "stop" | "switch" | "unknown";
export interface UsageChip {
  readonly kind: ChipKind;
  readonly text: string;
}

/** The first word of an account's label ("Claude · person-a" shows as "Claude"). */
export const shortLabel = (account: Pick<UsageGuardAccountView, "label">) =>
  account.label.split(/\s*[·(]/)[0]!.trim() || account.label;

const percentOf = (account: UsageGuardAccountView) =>
  account.reading.kind === "percent" ? Math.round(account.reading.percent) : null;

/**
 * The chip a workspace's header shows for an account. None below Warn, with the guard off, or in a
 * workspace that does not use the account. It follows that workspace's own thresholds.
 */
export function chipFor(
  account: UsageGuardAccountView,
  workspaceId: string,
  labelOf: (selection: ModelSelection) => string = (selection) => selection.model,
): UsageChip | null {
  const view = account.workspaces.find((entry) => entry.workspaceId === workspaceId);
  if (!view || view.state === "off") return null;
  const name = shortLabel(account);
  const percent = percentOf(account);
  if (view.state === "stopped")
    return { kind: "stop", text: `${name} ${percent ?? "?"}% · stopped` };
  if (view.state === "switched") {
    const target = view.switch?.preview?.target;
    return {
      kind: "switch",
      text: `${name} ${percent ?? "?"}% · ${target ? "on " + labelOf(target) : "switched"}`,
    };
  }
  if (view.state === "unreadable") return { kind: "unknown", text: `${name} usage unknown` };
  if (view.state !== "warned" || percent === null) return null;
  const stricter = view.companySet.includes("stop") && view.effective.stop !== undefined;
  return {
    kind: "warn",
    text: `${name} ${percent}%` + (stricter ? ` · stop at ${view.effective.stop}%` : ""),
  };
}

/** The chip a workspace's header shows: the most urgent one across the accounts it uses. */
export function headerChip(
  status: UsageGuardStatus | undefined,
  workspaceId: string,
  labelOf?: (selection: ModelSelection) => string,
): UsageChip | null {
  const order: ChipKind[] = ["stop", "unknown", "switch", "warn"];
  const chips = (status?.accounts ?? []).flatMap((account) => {
    const chip = chipFor(account, workspaceId, labelOf);
    return chip ? [chip] : [];
  });
  return chips.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0] ?? null;
}

export const stateWord = (view: Pick<UsageGuardWorkspaceView, "state">) =>
  ({
    off: "Off",
    normal: "Normal",
    warned: "Warn reached",
    stopped: "Stopped",
    switched: "Switched",
    unreadable: "Can't be read",
  })[view.state];

/** The account's most urgent state across the workspaces that use it. */
export function accountState(account: UsageGuardAccountView): UsageGuardWorkspaceView["state"] {
  if (!account.enabled) return "off";
  if (account.reading.kind !== "percent" && !account.workspaces.some((w) => w.state === "stopped"))
    return "unreadable";
  const rank = ["stopped", "switched", "warned", "normal"] as const;
  return rank.find((state) => account.workspaces.some((view) => view.state === state)) ?? "normal";
}

/**
 * The thresholds an account shows. A company-provided account has none of its own: it shows the
 * company's values in force, the lowest across the workspaces that use it.
 */
export function shownThresholds(account: UsageGuardAccountView): UsageThresholds {
  if (!account.readOnly) return account.thresholds;
  const shown: { -readonly [K in UsageThresholdKind]?: number } = {};
  for (const view of account.workspaces)
    for (const kind of ["warn", "switch", "stop"] as const) {
      const value = view.effective[kind];
      if (value !== undefined) shown[kind] = Math.min(shown[kind] ?? value, value);
    }
  return shown;
}

/** "Warn 75% · Switch 85% · Stop 95%", or "No thresholds set". */
export const thresholdText = (thresholds: UsageThresholds) =>
  [
    ["Warn", thresholds.warn],
    ["Switch", thresholds.switch],
    ["Stop", thresholds.stop],
  ]
    .flatMap(([word, value]) => (value === undefined ? [] : [`${word} ${value}%`]))
    .join(" · ") || "No thresholds set";

export const THRESHOLD_KINDS: ReadonlyArray<{ kind: UsageThresholdKind; label: string }> = [
  { kind: "warn", label: "Warn at" },
  { kind: "switch", label: "Switch at" },
  { kind: "stop", label: "Stop at" },
];

/** Choices for a threshold: Off, then 50% to 100% in steps of 5. */
export const thresholdChoices = [null, ...Array.from({ length: 11 }, (_, index) => 50 + index * 5)];

export function withThreshold(
  current: UsageThresholds,
  kind: UsageThresholdKind,
  value: number | null,
): UsageThresholds {
  const { [kind]: _removed, ...rest } = current;
  return value === null ? rest : { ...rest, [kind]: value };
}

const noOptions: UsageSwitchOptions = {
  runningChats: false,
  orchestrator: false,
  switchBack: false,
  withoutAsking: false,
};

export const settingsOf = (
  status: UsageGuardStatus | undefined,
  workspaceId: string,
): UsageGuardWorkspaceSettings =>
  status?.workspaces.find((entry) => entry.workspaceId === workspaceId) ?? {
    workspaceId,
    fallbacks: [],
    options: noOptions,
  };

/** Move one fallback up, or remove it. */
export const moveUp = <T>(list: ReadonlyArray<T>, index: number) =>
  index <= 0
    ? list
    : list.map((entry, at) =>
        at === index - 1 ? list[index]! : at === index ? list[index - 1]! : entry,
      );
export const removeAt = <T>(list: ReadonlyArray<T>, index: number) =>
  list.filter((_, at) => at !== index);

/** A line saying what a switch moves, from its preview. */
export function previewSummary(preview: {
  readonly projects: ReadonlyArray<unknown>;
  readonly recipes?: ReadonlyArray<unknown>;
  readonly chats: ReadonlyArray<{ readonly when: "now" | "after_turn" }>;
}) {
  const projects = preview.projects.length;
  const later = preview.chats.filter((chat) => chat.when === "after_turn").length;
  const now = preview.chats.length - later;
  const parts = [`${projects} ${projects === 1 ? "project" : "projects"}`];
  if (preview.recipes?.length)
    parts.push(`${preview.recipes.length} ${preview.recipes.length === 1 ? "recipe" : "recipes"}`);
  if (now > 0) parts.push(`${now} ${now === 1 ? "chat" : "chats"} now`);
  if (later > 0) parts.push(`${later} ${later === 1 ? "chat" : "chats"} after its turn`);
  return parts.join(", ");
}

/** Why a switch could not be applied, in plain words. */
export const switchProblem = (code: string | undefined, message: string | undefined) =>
  code === "preview_changed"
    ? "Preview changed, review again."
    : code === "declined"
      ? "You declined this switch for this usage window."
      : code === "not_person"
        ? "Only you can do this, from the Hub."
        : (message ?? "Could not change the usage guard.");

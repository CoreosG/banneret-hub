// Banneret Hub: company persona screens as pure functions. `personaAbilities` is the one place the
// screens decide what a person may do; the relay stays authoritative and refuses anything else.
import {
  PersonaHubBundleSettings,
  type PersonaFeature,
  type PersonaHubDelegation,
  type PersonaHubGrant,
  type PersonaHubItem,
  type PersonaHubModel,
  type PersonaHubNote,
  type PersonaHubRequest,
  type PersonaHubResult,
  type PersonaHubRule,
  type PersonaHubSettings,
  type PersonaHubTool,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface PersonaAbilities {
  /** Chat with a persona privately, on one's own usage. */
  readonly use: boolean;
  /** Assume, release and work the queue. */
  readonly assume: boolean;
  /** Decide requests and grants in Needs you. */
  readonly approve: boolean;
  readonly reports: boolean;
  /** Edit a persona's settings, approve its versions and review its memory. */
  readonly manage: boolean;
}

/** Null while the relay does not advertise personas: the screens and the sidebar row stay hidden. */
export function personaAbilities(feature: PersonaFeature | undefined): PersonaAbilities | null {
  if (feature === undefined) return null;
  const has = (name: PersonaFeature["permissions"][number]) => feature.permissions.includes(name);
  return {
    use: has("use"),
    assume: has("assume"),
    approve: has("approve"),
    reports: has("reports"),
    manage: has("manage"),
  };
}

export type DutyTone = "good" | "warn" | "muted";

/** The duty status next to a persona: who holds it, and whether its bundle is out of date. */
export function dutyLine(item: PersonaHubItem): { readonly text: string; readonly tone: DutyTone } {
  const { duty } = item;
  if (duty.kind === "unheld")
    return item.releasedForUsage
      ? { text: "Usage exhausted · Duty released", tone: "warn" }
      : { text: "No one on duty", tone: "muted" };
  const who =
    duty.kind === "you"
      ? "You"
      : duty.kind === "elsewhere"
        ? "You, on another machine"
        : duty.holder.login;
  if (duty.stale) return { text: `Bundle out of date · ${who}`, tone: "warn" };
  const usage = duty.usagePercent === undefined ? "" : ` · ${duty.usagePercent}% used`;
  return { text: `On duty · ${who}${usage}`, tone: "good" };
}

/** The one sentence under the duty status. */
export function dutyHint(item: PersonaHubItem): string {
  const { duty } = item;
  if (!item.ready) return "A persona manager approves a version before anyone can assume it.";
  if (duty.kind === "unheld")
    return item.releasedForUsage
      ? "Queued work stays available for the next holder."
      : "Requests wait in the queue until someone assumes duty.";
  if (duty.kind === "you" && duty.stale)
    return "Duty actions are paused until this machine loads the approved version.";
  if (duty.kind === "you") return "This machine keeps the duty while the Hub runs.";
  if (duty.kind === "elsewhere")
    return "Your session on another machine holds it. It ends when that session stops.";
  return "Only the person on duty reads the queue and the hand-off note.";
}

export type LeadAction = "assume" | "reload" | "chat" | null;

/**
 * The page header's one primary action: taking or repairing the duty when there is one to take,
 * otherwise a personal chat.
 */
export function leadAction(item: PersonaHubItem, abilities: PersonaAbilities): LeadAction {
  if (!item.ready) return null;
  if (abilities.assume && item.duty.kind === "unheld") return "assume";
  if (abilities.assume && item.duty.kind === "you" && item.duty.stale) return "reload";
  return abilities.use ? "chat" : null;
}

export const holdsDuty = (item: PersonaHubItem) => item.duty.kind === "you";

export const EMPTY_NOTE: PersonaHubNote = { goal: "", done: "", next: "" };

export const NOTE_FIELDS = [
  ["goal", "Goal"],
  ["done", "Done"],
  ["next", "Next"],
] as const satisfies ReadonlyArray<readonly [keyof PersonaHubNote, string]>;

export const modelKey = (model: PersonaHubModel) => `${model.provider}/${model.id}`;

export interface ModelChoice {
  readonly model: PersonaHubModel;
  readonly label: string;
}

/** This machine's ready providers' models, offered when the persona's own list cannot be read. */
export function machineModels(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ModelChoice> {
  return providers
    .filter((provider) => provider.enabled && provider.installed)
    .flatMap((provider) =>
      provider.models
        .filter((model) => !model.isLegacy)
        .map((model) => ({
          model: { provider: provider.driver, id: model.slug },
          label: `${provider.displayName ?? provider.driver} · ${model.name}`,
        })),
    );
}

/** What to say when the relay refused an action; null for an answer that is not a refusal. */
export function refusalMessage(result: PersonaHubResult): string | null {
  switch (result.kind) {
    case "off":
      return "Company personas are off in this workspace.";
    case "held":
      return "Someone else assumed this persona's duty first.";
    case "forbidden":
      return "Your role does not allow this.";
    case "notHolding":
      return "This machine no longer holds the duty.";
    case "outdated":
      return "A newer version was approved. Load the approved version first.";
    case "modelNotAllowed":
      return "This persona does not allow that model. Choose another.";
    case "closed":
      return "Someone else already decided this.";
    case "conditionFailed":
      return "A condition for this grant no longer holds.";
    case "noProvider":
      return "No provider on this machine runs that model. Choose another.";
    case "invalid":
      return "The company relay did not accept that. Check the entries and try again.";
    case "secret":
      return "That looks like it holds a password or key. Remove it and try again.";
    case "changed":
      return "Someone saved a newer version while you were editing. Copy your text, close this and edit again.";
    case "duplicate":
      return "An earlier version has exactly this content, so no new version was made. Change something and save again.";
    case "unavailable":
      return "The company relay could not be reached. Try again.";
    default:
      return null;
  }
}

export const requestStateLabel: Record<PersonaHubRequest["state"], string> = {
  queued: "Queued",
  awaiting_approval: "Awaiting approval",
  judging: "Persona decides",
  accepted: "Ready",
  refused: "Declined",
  done: "Done",
};

const shortHead = (head: string) => head.slice(0, 7);

/** "Pull request #48 in example-org/app at b57c3d2", or the environment the grant covers. */
export function grantScope(grant: PersonaHubGrant): string {
  const { scope } = grant;
  if (scope.kind === "environment") return `One environment (${scope.environmentId})`;
  const repository = scope.repository.split("/").slice(1).join("/") || scope.repository;
  return `Pull request #${scope.number} in ${repository} at ${shortHead(scope.head)}`;
}

const CONDITION_TEXT: Record<string, string> = {
  checks_passed: "checks pass",
  review_clear: "the review is clear",
  up_to_date: "the branch is up to date",
};

/** "a", "a and b" or "a, b and c". */
const listed = (parts: ReadonlyArray<string>) =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;

/** The grant's conditions as one sentence; unknown conditions are named as conditions. */
export function grantConditions(grant: PersonaHubGrant): string | null {
  if (grant.conditions.length === 0) return null;
  const parts = grant.conditions.map((condition) =>
    condition.startsWith("requester_role:")
      ? `the requester has the ${condition.slice("requester_role:".length)} role`
      : (CONDITION_TEXT[condition] ?? "a company condition holds"),
  );
  return `Only while ${listed(parts)}.`;
}

/** The conditions on a change, as the editor offers them. */
export const CHANGE_CONDITIONS = [
  ["checks_passed", "Checks pass"],
  ["review_clear", "The review is clear"],
  ["up_to_date", "The branch is up to date"],
] as const;

/** A delegated permission as one row of the editor holds it. */
export interface DelegationDraft {
  readonly permission: string;
  readonly changes: ReadonlyArray<(typeof CHANGE_CONDITIONS)[number][0]>;
  /** The requester must hold every one of these; the editor picks at most one. */
  readonly roles: ReadonlyArray<string>;
}

export const delegationDraft = ({
  permission,
  conditions,
}: PersonaHubDelegation): DelegationDraft => ({
  permission,
  changes: conditions.flatMap((c) => (c.kind === "requester_role" ? [] : [c.kind])),
  roles: conditions.flatMap((c) => (c.kind === "requester_role" ? [c.role] : [])),
});

/** The delegations as typed, or null while one names no permission or two name the same. */
export function delegationsFrom(
  drafts: ReadonlyArray<DelegationDraft>,
): ReadonlyArray<PersonaHubDelegation> | null {
  const delegations = new Map<string, PersonaHubDelegation>();
  for (const draft of drafts) {
    const permission = draft.permission.trim();
    if (!permission || delegations.has(permission)) return null;
    delegations.set(permission, {
      permission,
      conditions: [
        ...draft.changes.map((kind) => ({ kind })),
        ...draft.roles.map((role) => ({ kind: "requester_role" as const, role })),
      ],
    });
  }
  return [...delegations.values()];
}

/** One delegated permission as a manager reads it. */
export function delegationText(
  { permission, conditions }: PersonaHubDelegation,
  roleName: (id: string) => string,
): string {
  const parts = conditions.map((c) =>
    c.kind === "requester_role"
      ? `the requester has the ${roleName(c.role)} role`
      : (CONDITION_TEXT[c.kind] ?? c.kind),
  );
  return `${permission} · ${parts.length > 0 ? `only while ${listed(parts)}` : "no conditions"}`;
}

/** "Expires in 30 minutes", "Expires in 2 hours" or "Expired". */
export function expiryText(expiresAt: string, now: number): string {
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left) || left <= 0) return "Expired";
  const minutes = Math.ceil(left / 60_000);
  if (minutes < 120) return `Expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Expires in ${hours} hours`;
  return `Expires in ${Math.round(hours / 24)} days`;
}

/** Turns a permission id such as `board.signOff` into words for a grant title. */
export function permissionLabel(permission: string): string {
  const last = permission.split(".").at(-1) ?? permission;
  const words = last
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const handlingLabel: Record<PersonaHubRule["handling"], string> = {
  approval: "Human approval",
  judge: "Persona judges",
  auto: "Accept automatically",
};

export const tierLabel = (tier: number) => (tier > 1 ? `Tier ${tier} or above` : "Any listed tier");

/** A tier is a model's place in the persona's list, so there are as many as it lists. */
export const tierChoices = (settings: PersonaHubSettings): ReadonlyArray<number> =>
  Array.from(
    { length: Math.max(settings.models.length, settings.minimumTier ?? 1) },
    (_, index) => index + 1,
  );

/** The allowed models as they are edited: one `provider/model` per line, lowest tier first. */
export const modelText = (models: ReadonlyArray<PersonaHubModel>) =>
  models.map(({ provider, id }) => `${provider}/${id}`).join("\n");

/** The models typed, or null when a line is not `provider/model`. A repeated line counts once. */
export function modelLines(text: string): ReadonlyArray<PersonaHubModel> | null {
  const models = new Map<string, PersonaHubModel>();
  for (const line of text.split("\n").map((entry) => entry.trim())) {
    if (!line) continue;
    // The model's own name may hold slashes; the provider's never does.
    const slash = line.indexOf("/");
    if (slash < 1 || slash === line.length - 1) return null;
    const model = { provider: line.slice(0, slash), id: line.slice(slash + 1) };
    models.set(modelKey(model), model);
  }
  return [...models.values()];
}

/** A tool of the bundle as one row of the editor holds it. */
export interface ToolDraft {
  readonly name: string;
  readonly repositoryAccess: boolean;
  readonly permission: string;
}

/** The tools as typed, or null while one has no name or two share one. */
export function bundleTools(
  drafts: ReadonlyArray<ToolDraft>,
): ReadonlyArray<PersonaHubTool> | null {
  const tools = new Map<string, PersonaHubTool>();
  for (const draft of drafts) {
    const name = draft.name.trim();
    if (!name || tools.has(name)) return null;
    const permission = draft.permission.trim();
    tools.set(name, {
      name,
      repositoryAccess: draft.repositoryAccess,
      ...(permission && { permission }),
    });
  }
  return [...tools.values()];
}

/** One tool as a manager reviews it, with what the relay asks before admitting a call to it. */
export const toolText = ({ name, repositoryAccess, permission }: PersonaHubTool) =>
  [name, repositoryAccess && "works on a repository", permission && `needs ${permission}`]
    .filter(Boolean)
    .join(" · ");

const decodeBundleSettings = Schema.decodeUnknownOption(PersonaHubBundleSettings);

/** Whether the typed settings can be saved: nothing, or one JSON object. */
export const isBundleSettings = (text: string) =>
  Option.isSome(decodeBundleSettings(text.trim() || "{}"));

type DutySettings = NonNullable<NonNullable<PersonaHubSettings["bundle"]>["duty"]>;

export const dutyMachineLabel = {
  any: "Any machine",
  shared: "A shared machine",
  sandbox: "A sandbox",
} as const;

/** The minutes typed between checks: null for none, undefined for what the Hub does not take. */
export function watchMinutesTyped(text: string): number | null | undefined {
  const typed = text.trim();
  if (!typed) return null;
  return /^\d{1,6}$/.test(typed) && Number(typed) >= 15 ? Number(typed) : undefined;
}

/** What a persona's two duty loop settings amount to. */
export function dutySummary({ watchMinutes, runsOn }: DutySettings): string {
  const check =
    watchMinutes === null
      ? "No scheduled check."
      : `A scheduled check every ${watchMinutes} minutes.`;
  const work = {
    any: "Work runs on whichever machine holds the duty.",
    shared:
      "Work runs only while a shared machine holds the duty. The relay does not enforce this.",
    sandbox: "Work runs only while a sandbox holds the duty. The relay does not enforce this.",
    nowhere: "The saved machine setting is not one this Hub knows, so work waits.",
  }[runsOn];
  return `${check} ${work}`;
}

/** "Version 7 approved · Version 8 ready for review". */
export function bundleStatus(settings: PersonaHubSettings): string {
  const { approvedVersion, pending } = settings;
  const parts = [
    ...(approvedVersion === null ? [] : [`Version ${approvedVersion} approved`]),
    ...(pending ? [`Version ${pending.version} ready for review`] : []),
  ];
  return parts.join(" · ") || "No version yet";
}

const ACTIVITY_TEXT: Record<string, string> = {
  configure: "Changed the settings",
  put_bundle: "Added a new version",
  approve_bundle: "Approved a version",
  start: "Started a session",
  assume: "Assumed duty",
  release: "Released duty",
  request: "Made a request",
  decide_request: "Decided a request",
  judge: "Judged a request",
  act: "Acted for the persona",
  report: "Posted a report",
  propose_memory: "Proposed a memory",
  decide_memory: "Reviewed a memory",
  propose_grant: "Proposed a grant",
  decide_grant: "Decided a grant",
  use_grant: "Used a grant",
};

/** One audit entry in words; an action this build does not know is named as the relay names it. */
export function activityLabel(entry: PersonaHubSettings["activity"][number]): string {
  if (entry.tool) return `Used the ${entry.tool.replace(/_/g, " ")} tool`;
  return ACTIVITY_TEXT[entry.action] ?? entry.action.replace(/_/g, " ");
}

/** The repositories typed one per line, without blanks, repeats or a pasted "https://". */
export const repositoryLines = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split("\n")
      .map((line) =>
        line
          .trim()
          .replace(/^https:\/\//, "")
          .replace(/(\.git)?\/?$/, "")
          .toLowerCase(),
      )
      .filter(Boolean),
  ),
];

/** "Release review" as the relay's id for a request type; empty when nothing usable was typed. */
export const requestTypeId = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 40);

/** The fixed reason sent with an approval: the relay requires one, and a click approves. */
export const APPROVE_REASON = "Approved.";

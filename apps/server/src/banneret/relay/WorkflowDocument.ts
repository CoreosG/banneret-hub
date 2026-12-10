// Banneret Hub: the company's workflow document (docs/banneret/relay-v1/README.md, "Workflow document"). The
// relay serves it inline in the enrolled capabilities response, so it is read with them and has their
// `capabilitiesVersion`. The Hub reads the keys it uses; a key that is absent or malformed has no rule.
import {
  isReleaseToken,
  LEASE_TAKEOVER_AGENT_FLAG,
  LEASE_TAKEOVER_HISTORY_FLAG,
  leaseTakeoverPolicy,
  type LeaseClockPolicy,
  parseBanneretRelayAddress,
  type LeaseReasonEntry,
  type PoolRequirement,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export interface WorkflowDocument {
  /** `release.reasons`, in display order; null when the document lists none, so the shipped list applies. */
  readonly releaseReasons: ReadonlyArray<LeaseReasonEntry> | null;
  /** `leases.labels.paused`: the label a release puts on open draft pull requests; null puts none. */
  readonly pauseLabel: string | null;
  /** `leases.labels.claimed`: the label a take puts on the issue; absent means `claimed`. */
  readonly claimLabel?: string;
  /** `leases.assigneeCountsAsHold`: an assigned task is held by its assignees, claim or not. */
  readonly assigneeCountsAsHold?: true;
  /** `leases.maxPerPerson`: how many tasks one person may hold at once; absent means no limit. */
  readonly maxLeasesPerPerson?: number;
  readonly leaseTakeover?: LeaseClockPolicy;
  /** The relay accepts takeovers of agent claims. */
  readonly leaseTakeoverAgent?: true;
  readonly leaseTakeoverHistory?: true;
  readonly pool?: PoolRequirement;
  /** `sandboxHandoff`; read it with `sandboxHandoffOf`. */
  readonly sandboxHandoff?: SandboxHandoff;
}

export const SANDBOX_PROCEDURE_STEPS = [
  "task",
  "join",
  "starting",
  "startingOutside",
  "running",
  "runningOutside",
  "runningOutsideLive",
  "expiring",
  "closed",
] as const;

/**
 * What the company says around a sandbox booking. The Hub sends the booking receipt and checks the claim; the
 * sentences and the notice time are the company's. The default template pack sets them
 * (docs/banneret/template-pack/workflow.json).
 */
export interface SandboxHandoff {
  /** How long before the booking ends the near-expiry notice goes out; 0 sends none. */
  readonly expiryNoticeSeconds: number;
  /** A step with no text adds nothing to what the Hub sends. */
  readonly procedure: Readonly<Partial<Record<(typeof SANDBOX_PROCEDURE_STEPS)[number], string>>>;
}

const NO_SANDBOX_HANDOFF: SandboxHandoff = { expiryNoticeSeconds: 0, procedure: {} };

export const sandboxHandoffOf = (document: WorkflowDocument | null | undefined): SandboxHandoff =>
  document?.sandboxHandoff ?? NO_SANDBOX_HANDOFF;

export const SANDBOX_CLAIM_REQUIRED =
  "This company requires a sandbox for task claims (pool.sandboxes.required). Claim from the running sandbox with its booking ID.";

export const NO_WORKFLOW: WorkflowDocument = { releaseReasons: null, pauseLabel: null };

/** The contract's caps: 32 reasons, labels of 1 to 80 characters. GitHub's label names stop at 50. */
const MAX_REASONS = 32;
const MAX_REASON_LABEL = 80;
const MAX_LABEL_NAME = 50;
const MAX_PROCEDURE_TEXT = 4000;
const NOT_LISTED = new Set(["other", "lost_claim", "take_failed"]);
const LINE_BREAK = /[\n\r\u2028\u2029]/;

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const plain = (value: unknown, max: number): string | undefined =>
  typeof value === "string" &&
  value.trim() !== "" &&
  Array.from(value).length <= max &&
  !LINE_BREAK.test(value)
    ? value
    : undefined;

function releaseReasons(document: Readonly<Record<string, unknown>> | undefined) {
  const listed = record(document?.release)?.reasons;
  if (!Array.isArray(listed)) return null;
  const reasons: LeaseReasonEntry[] = [];
  for (const value of listed) {
    if (reasons.length === MAX_REASONS) break;
    const entry = record(value);
    const id = entry?.id;
    const label = plain(entry?.label, MAX_REASON_LABEL);
    // A broken entry is left out alone, so one typo does not bring back the shipped list.
    if (typeof id !== "string" || !isReleaseToken(id) || NOT_LISTED.has(id) || !label) continue;
    if (reasons.some((reason) => reason.id === id)) continue;
    reasons.push({ id, label, freeToContinueDefault: entry?.freeToContinueDefault === true });
  }
  return reasons;
}

/** A label name the tracker can add and remove; null for anything else. */
const labelName = (value: unknown): string | null => {
  const name = plain(value, MAX_LABEL_NAME)?.trim();
  return name && name !== "." && name !== ".." && !name.includes("/") ? name : null;
};

function sandboxHandoff(
  document: Readonly<Record<string, unknown>> | undefined,
): SandboxHandoff | undefined {
  const section = record(document?.sandboxHandoff);
  if (!section) return undefined;
  const seconds = section.expiryNoticeSeconds;
  const texts = record(section.procedure);
  const procedure: Partial<Record<(typeof SANDBOX_PROCEDURE_STEPS)[number], string>> = {};
  for (const step of SANDBOX_PROCEDURE_STEPS) {
    const text = texts?.[step];
    if (typeof text === "string" && text.trim() && text.length <= MAX_PROCEDURE_TEXT)
      procedure[step] = text;
  }
  return {
    expiryNoticeSeconds:
      typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0,
    procedure,
  };
}

/** Reads the workflow document from an enrolled capabilities body. */
export function readWorkflow(capabilities: unknown): WorkflowDocument {
  const signed = record(capabilities);
  const document = record(signed?.workflow);
  const sandboxRequired = record(record(signed?.pool)?.sandboxes)?.required === "on";
  const leases = record(document?.leases);
  const pauseLabel = labelName(record(leases?.labels)?.paused);
  const claimLabel = labelName(record(leases?.labels)?.claimed);
  const maxPerPerson = leases?.maxPerPerson;
  const leaseTakeover = leaseTakeoverPolicy(capabilities);
  const handoff = sandboxHandoff(document);
  const sections = signed?.sections;
  const board = Array.isArray(sections)
    ? sections.map(record).find((section) => section?.kind === "board")
    : undefined;
  const flags: ReadonlyArray<unknown> = Array.isArray(board?.flags) ? board.flags : [];
  const leaseTakeoverHistory = flags.includes(LEASE_TAKEOVER_HISTORY_FLAG);
  return {
    releaseReasons: releaseReasons(document),
    pauseLabel,
    ...(claimLabel !== null && { claimLabel }),
    ...(leases?.assigneeCountsAsHold === true && { assigneeCountsAsHold: true }),
    ...(typeof maxPerPerson === "number" &&
      Number.isInteger(maxPerPerson) &&
      maxPerPerson > 0 && { maxLeasesPerPerson: maxPerPerson }),
    ...(leaseTakeover && { leaseTakeover }),
    ...(leaseTakeover && flags.includes(LEASE_TAKEOVER_AGENT_FLAG) && { leaseTakeoverAgent: true }),
    ...(leaseTakeoverHistory && { leaseTakeoverHistory: true }),
    ...(sandboxRequired && { pool: { sandboxes: { required: "on" } } }),
    ...(handoff && { sandboxHandoff: handoff }),
  };
}

export interface WorkflowDocumentsShape {
  /** The document last read from a joined relay; null before its capabilities are read. */
  readonly get: (relayOrigin: string) => WorkflowDocument | null;
  readonly set: (relayOrigin: string, document: WorkflowDocument | null) => void;
}

export const NO_WORKFLOW_DOCUMENTS: WorkflowDocumentsShape = { get: () => null, set: () => {} };

/**
 * Each relay's document, written by the feed that reads its capabilities and read by take and release. It sits
 * below both: the feed is built on top of the lease service, so neither can ask the other.
 */
export class WorkflowDocuments extends Context.Reference<WorkflowDocumentsShape>(
  "t3/banneret/relay/WorkflowDocuments",
  { defaultValue: () => NO_WORKFLOW_DOCUMENTS },
) {}

/** Keyed by the origin as the enrolment keys its relays, so any spelling a caller has finds it. */
const keyOf = (relayOrigin: string) => {
  const address = parseBanneretRelayAddress(relayOrigin);
  return address.ok ? address.origin : relayOrigin;
};

export const layer = Layer.sync(WorkflowDocuments, () => {
  const documents = new Map<string, WorkflowDocument>();
  return {
    get: (relayOrigin) => documents.get(keyOf(relayOrigin)) ?? null,
    set: (relayOrigin, document) => {
      if (document === null) documents.delete(keyOf(relayOrigin));
      else documents.set(keyOf(relayOrigin), document);
    },
  } satisfies WorkflowDocumentsShape;
});

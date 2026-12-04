// Banneret Hub: the company's workflow document (docs/banneret/relay-v1/README.md, "Workflow document"). The
// relay serves it inline in the enrolled capabilities response, so it is read with them and has their
// `capabilitiesVersion`. The Hub reads the keys it uses; a key that is absent or malformed has no rule.
import {
  isReleaseToken,
  LEASE_TAKEOVER_HISTORY_FLAG,
  leaseTakeoverPolicy,
  type LeaseClockPolicy,
  parseBanneretRelayAddress,
  type LeaseReasonEntry,
  type PoolRequirement,
  TaskLeaseError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { RelayEnrolment } from "./Enrolment.ts";

export interface WorkflowDocument {
  /** `release.reasons`, in display order; null when the document lists none, so the shipped list applies. */
  readonly releaseReasons: ReadonlyArray<LeaseReasonEntry> | null;
  /** `leases.labels.paused`: the label a release puts on open draft pull requests; null puts none. */
  readonly pauseLabel: string | null;
  readonly leaseTakeover?: LeaseClockPolicy;
  readonly leaseTakeoverHistory?: true;
  readonly pool?: PoolRequirement;
}

export const SANDBOX_CLAIM_REQUIRED =
  "This company requires a sandbox for task claims (pool.sandboxes.required). Claim from the running sandbox with its booking ID.";

export const NO_WORKFLOW: WorkflowDocument = { releaseReasons: null, pauseLabel: null };

/** The contract's caps: 32 reasons, labels of 1 to 80 characters. GitHub's label names stop at 50. */
const MAX_REASONS = 32;
const MAX_REASON_LABEL = 80;
const MAX_LABEL_NAME = 50;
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

/** Reads the workflow document from an enrolled capabilities body. */
export function readWorkflow(capabilities: unknown): WorkflowDocument {
  const signed = record(capabilities);
  const document = record(signed?.workflow);
  const sandboxRequired = record(record(signed?.pool)?.sandboxes)?.required === "on";
  const paused = plain(record(record(document?.leases)?.labels)?.paused, MAX_LABEL_NAME)?.trim();
  const pauseLabel =
    paused && paused !== "." && paused !== ".." && !paused.includes("/") ? paused : null;
  const leaseTakeover = leaseTakeoverPolicy(capabilities);
  const sections = signed?.sections;
  const board = Array.isArray(sections)
    ? sections.map(record).find((section) => section?.kind === "board")
    : undefined;
  const leaseTakeoverHistory =
    Array.isArray(board?.flags) && board.flags.includes(LEASE_TAKEOVER_HISTORY_FLAG);
  return {
    releaseReasons: releaseReasons(document),
    pauseLabel,
    ...(leaseTakeover && { leaseTakeover }),
    ...(leaseTakeoverHistory && { leaseTakeoverHistory: true }),
    ...(sandboxRequired && { pool: { sandboxes: { required: "on" } } }),
  };
}

export interface WorkflowDocumentsShape {
  /** The document last read from a joined relay; null before its capabilities are read. */
  readonly get: (relayOrigin: string) => WorkflowDocument | null;
  readonly set: (relayOrigin: string, document: WorkflowDocument | null) => void;
}

export const workflowForClaim = Effect.fn("WorkflowDocuments.forClaim")(function* (
  relayOrigin: string,
  documents: WorkflowDocumentsShape,
  enrolment: { readonly relay: (origin: string) => Effect.Effect<RelayEnrolment | undefined> },
) {
  const known = documents.get(relayOrigin);
  if (known) return known;
  const relay = yield* enrolment.relay(relayOrigin);
  if (!relay) return NO_WORKFLOW;
  return yield* relay.signedGet("/relay/v1/capabilities").pipe(
    Effect.map((reply) => readWorkflow(reply.body)),
    Effect.mapError(
      () =>
        new TaskLeaseError({
          reason: "unavailable",
          detail:
            "Could not check the company’s sandbox requirement. Try again when the relay is available.",
        }),
    ),
  );
});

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

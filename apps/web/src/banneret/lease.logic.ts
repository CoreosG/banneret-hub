// Banneret Hub: words and rules for take and release (relay-v1 "Lease protocol"). The server's
// LeaseService decides what may run and writes to the tracker; these only name reasons, build the
// release form's note and say what happened in plain words.
import {
  checkReleaseComment,
  LEASE_NOTE_MAX_BYTES,
  LEASE_REASON_TEXT_MAX,
  offeredReleaseReasons,
  utf8Length,
  type BanneretBoardCard,
  type BanneretLastRelease,
  type LeaseReasonEntry,
  type TaskLeaseResult,
  type TaskLeaseStatus,
} from "@t3tools/contracts";

import { takeLine } from "./takeChoice.logic";
import { humanizeWord } from "./ui/status";

/** A losing withdrawal can leave just the assignment, with the winner still holding the task. */
export function hasLeftoverAssignment(status: TaskLeaseStatus) {
  const { lease, viewer } = status;
  return (
    status.actions.withdraw &&
    viewer != null &&
    lease != null &&
    lease.holder.toLowerCase() !== viewer.toLowerCase() &&
    !lease.claimants.some((login) => login.toLowerCase() === viewer.toLowerCase())
  );
}

export function withdrawLabel(status: TaskLeaseStatus) {
  return hasLeftoverAssignment(status) ? "Unassign me" : "Withdraw";
}

/** A finish repairs the tracker state. The first remaining claimant owns a partial take. */
export function retryLeaseLabel(status: TaskLeaseStatus) {
  const { lease, viewer } = status;
  if (!lease || !viewer || lease.holder.toLowerCase() !== viewer.toLowerCase())
    return "Retry update";
  if (lease.claimants.length === 0) return "Retry release";
  return lease.claimants[0]?.toLowerCase() === viewer.toLowerCase()
    ? "Retry claim"
    : "Retry update";
}

/** The relay's `release.reasons`, as the feed carries it; absent means the shipped list. */
export type ListedReasons = ReadonlyArray<LeaseReasonEntry> | null | undefined;

const OTHER: LeaseReasonEntry = { id: "other", label: "Other", freeToContinueDefault: false };

/** The reasons a person picks, in the company's order, then Other. */
export const releaseReasonOptions = (listed: ListedReasons): ReadonlyArray<LeaseReasonEntry> => [
  ...offeredReleaseReasons(listed),
  OTHER,
];

/** The company's label exactly as given; a token it does not list keeps its own words, readably. */
export const releaseReasonLabel = (reason: string, listed: ListedReasons): string =>
  releaseReasonOptions(listed).find((option) => option.id === reason)?.label ??
  humanizeWord(reason);

export interface ReleaseForm {
  readonly reason: string | null;
  readonly otherText: string;
  readonly goal: string;
  readonly done: string;
  readonly next: string;
  readonly freeToContinue: boolean;
}

export const emptyReleaseForm: ReleaseForm = {
  reason: null,
  otherText: "",
  goal: "",
  done: "",
  next: "",
  freeToContinue: false,
};

/** Choosing a reason resets the toggle to that reason's default. */
export const chooseReason = (form: ReleaseForm, reason: LeaseReasonEntry): ReleaseForm => ({
  ...form,
  reason: reason.id,
  freeToContinue: reason.freeToContinueDefault,
});

/** Plain lines, no markup: the relay and the Hub show the note as written. */
export function releaseNote(form: Pick<ReleaseForm, "goal" | "done" | "next">): string {
  return [
    ["Goal", form.goal],
    ["Done", form.done],
    ["Next", form.next],
  ]
    .map(([label, value]) => [label, (value ?? "").replace(/\s+/g, " ").trim()] as const)
    .filter(([, value]) => value !== "")
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

export const otherTextLength = (text: string): number => Array.from(text).length;
export const noteBytes = (form: ReleaseForm): number => utf8Length(releaseNote(form));
export const NOTE_MAX_BYTES = LEASE_NOTE_MAX_BYTES;
export const OTHER_TEXT_MAX = LEASE_REASON_TEXT_MAX;

/** Why the form cannot be sent yet, or null. The server checks the same rules again. */
export function releaseFormProblem(form: ReleaseForm, listed: ListedReasons): string | null {
  if (form.reason === null) return "Pick a reason.";
  const note = releaseNote(form);
  return checkReleaseComment(
    {
      reason: form.reason,
      reasonText: form.reason === "other" ? form.otherText : undefined,
      freeToContinue: form.freeToContinue,
      note: note === "" ? undefined : note,
    },
    offeredReleaseReasons(listed),
  );
}

/** Someone else's claim this person may release, with who holds it; null when there is none. */
export function releaseForOther({ actions, lease }: TaskLeaseStatus) {
  return actions.delegatedRelease && lease
    ? { ...actions.delegatedRelease, holder: lease.holder }
    : null;
}
export type ReleaseForOther = NonNullable<ReturnType<typeof releaseForOther>>;

/** The release call's input, without the issue reference. */
export function releaseInput(
  form: ReleaseForm & { readonly reason: string },
  forOther?: ReleaseForOther,
) {
  const note = releaseNote(form);
  const text = form.otherText.trim();
  return {
    reason: form.reason,
    freeToContinue: form.freeToContinue,
    ...(form.reason === "other" && text !== "" ? { reasonText: text } : {}),
    ...(note === "" ? {} : { note }),
    // Names the one claim the person saw, so a newer claim is never ended by this press.
    ...(forOther && {
      delegatedRelease: { claim: forOther.claim, holderId: forOther.holderId },
    }),
  };
}

/** One last release, from the board card or from the lease check (whose `by` is a login). */
export interface LastReleaseView {
  readonly by: string;
  readonly at: string;
  readonly reason: string;
  readonly freeToContinue: boolean;
  readonly reasonText?: string | undefined;
  readonly note?: string | undefined;
}

export function lastReleaseView(
  check: TaskLeaseStatus | null,
  card: BanneretLastRelease | undefined,
): LastReleaseView | null {
  if (check !== null) return check.lastRelease;
  if (card === undefined) return null;
  return { ...card, by: card.by.login };
}

/** "Out of usage", or "Other: not needed after the redesign". */
export function releaseReasonLine(
  release: Pick<LastReleaseView, "reason" | "reasonText">,
  listed: ListedReasons,
): string {
  const label = releaseReasonLabel(release.reason, listed);
  return release.reasonText === undefined ? label : `${label}: ${release.reasonText}`;
}

/** "Free to continue · from ada · Out of usage" for a card the last holder left for others. */
export function freeToContinueLine(release: BanneretLastRelease, listed: ListedReasons): string {
  const from = release.by.login.trim();
  return [
    "Free to continue",
    ...(from === "" ? [] : [`from ${from}`]),
    releaseReasonLabel(release.reason, listed),
  ].join(" · ");
}

export const isFreeToContinue = (card: Pick<BanneretBoardCard, "lease" | "lastRelease">) =>
  card.lease === undefined && card.lastRelease?.freeToContinue === true;

/** Free to continue cards first, each group in the relay's order. */
export function freeToContinueFirst(
  cards: ReadonlyArray<BanneretBoardCard>,
): ReadonlyArray<BanneretBoardCard> {
  return [...cards.filter(isFreeToContinue), ...cards.filter((card) => !isFreeToContinue(card))];
}

/** What a finished operation says. Null when the new status speaks for itself. */
export function outcomeMessage(result: TaskLeaseResult): string | null {
  if (result.detail !== undefined) return result.detail;
  switch (result.outcome) {
    case "taken":
      // What the take did with the task, when the person chose: sent, started, claimed, or why nothing was.
      return takeLine(result)?.text ?? "Taken by you.";
    case "takeover_pending":
      return "Takeover notice posted.";
    case "released":
      return "Released.";
    case "withdrawn":
      return "Your claim is withdrawn.";
    case "lost": {
      const winner = result.status.lease?.holder;
      return winner === undefined ? "Someone else took it first." : `${winner} took it first.`;
    }
    case "incomplete":
      return "The tracker only saved part of the change. Check the task to see your options.";
  }
}

/** The tone of a finished operation's message. */
export const outcomeTone = (result: TaskLeaseResult): "ok" | "warn" | "error" =>
  result.outcome === "taken" ||
  result.outcome === "takeover_pending" ||
  result.outcome === "released" ||
  result.outcome === "withdrawn"
    ? result.detail === undefined && takeLine(result)?.tone !== "warn"
      ? "ok"
      : "warn"
    : result.outcome === "lost"
      ? "warn"
      : "error";

/** The tag of a failed call's error, as the RPC layer hands it over. */
export interface LeaseCallFailure {
  readonly tag: string | null;
  readonly detail: string | null;
}

/** One plain sentence for a call that was refused or failed. The server's own words win. */
export function leaseFailureMessage(failure: LeaseCallFailure): string {
  switch (failure.tag) {
    case "TaskLeaseError":
      return failure.detail ?? "The tracker refused the change.";
    case "EnvironmentAuthorizationError":
      return "This device may not change tasks on this server. Ask its owner for operate access.";
    case "EnvironmentRpcUnavailableError":
      return "The Hub server is not reachable. Check the task before trying again.";
    default:
      return "The call failed. Check the task before trying again.";
  }
}

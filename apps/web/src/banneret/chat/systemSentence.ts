// Banneret Hub: a relay system line in plain words, built from its `detail` (docs/banneret/relay-v1,
// "System lines"). A line without the facts its sentence needs has no sentence, and the Hub shows the
// relay's own text. So no sentence says less than that text.
import {
  offeredReleaseReasons,
  type ChatAsk,
  type ChatMessage,
  type ChatSystemDetail,
  type Handoff,
} from "@t3tools/contracts";
import { countLabel } from "../countLabel";
import type { ListedReasons } from "../lease.logic";
import {
  askEnding,
  askNoun,
  handoffStalled,
  handoffStatus,
  stateLabels,
  type AskNoun,
} from "./askEnding";

/** `reason` is text a person or agent typed. It shows as written, on its own line. */
export type SystemSentence = { readonly text: string; readonly reason?: string | undefined };

type Facts = {
  readonly detail: ChatSystemDetail;
  /** The actor's login, or an agent's chat name. */
  readonly who: string | undefined;
  readonly kind: ChatAsk["kind"] | undefined;
  /** The company's release reasons (workflow document); absent means the shipped list. */
  readonly reasons: ListedReasons;
};

const said = (text: string, reason?: string): SystemSentence =>
  reason ? { text, reason } : { text };

/**
 * The relay uses the same field for a reason id and free text. Treat only known ids as labels.
 */
function released({ who, detail: { reason }, reasons }: Facts, plain: string) {
  if (!who || !reason) return undefined;
  const entry =
    reasons?.find(({ id }) => id === reason) ??
    offeredReleaseReasons(undefined).find(({ id }) => id === reason);
  if (!entry) return said(`${who} ${plain}`, reason);
  const { label } = entry;
  return said(`${who} released the task: ${label}${/[.!?]$/.test(label) ? "" : "."}`);
}

const isAskState = (state: string): state is ChatAsk["state"] => Object.hasOwn(stateLabels, state);

function askChanged({ who, kind, detail: { state, reason } }: Facts) {
  if (!state || !isAskState(state)) return undefined;
  const noun: AskNoun = askNoun(kind);
  // The same words as on the ask's card, from the relay's reason code.
  const ending = () => askEnding({ kind, state, reason })!.text;
  const words: Readonly<Record<ChatAsk["state"], () => SystemSentence>> = {
    waiting_owner: () => said(`The ${noun} is waiting for approval.`),
    open: () => said(who ? `${who} approved the ${noun}.` : `The ${noun} is open.`),
    draft: () =>
      said(
        who
          ? `${who} drafted an answer. It is waiting for approval.`
          : "A draft answer is waiting for approval.",
      ),
    answered: () => said(who ? `${who} answered the ${noun}.` : `The ${noun} was answered.`),
    // A decline's reason is the person's own text.
    declined: () =>
      said(who ? `${who} declined the ${noun}.` : `The ${noun} was declined.`, reason),
    cancelled: () => said(who ? `${who} cancelled the ${noun}.` : ending()),
    unanswered: () =>
      said(
        !who
          ? ending()
          : reason
            ? `${who} gave no result. ${ending()}`
            : `${who} ended the ${noun} without a result.`,
      ),
    expired: () => said(ending()),
    orphaned: () => said(ending()),
  };
  return words[state]();
}

/** The hand-off card's words, for a line that knows only the one person it is about. */
const offerStands = (state: Handoff["state"], name: string) =>
  handoffStatus({
    state,
    from: { id: "", login: name },
    to: { id: "", login: name },
    expiresAt: "",
  }).text;

function handoffClosed({ who, detail: { state, reason } }: Facts) {
  if (state === "withdrawn") return who ? said(offerStands("withdrawn", who), reason) : undefined;
  if (state === "expired") return said(offerStands("expired", ""));
  if (state === "void") return said(offerStands("void", "The giver"));
  if (state === "closed")
    return said(who ? `${who} took the task. The hand-off has ended.` : offerStands("closed", ""));
  return undefined;
}

const events: Readonly<Record<string, (facts: Facts) => SystemSentence | undefined>> = {
  task_linked: ({ who, detail: { title } }) =>
    title
      ? said(who ? `${who} started the discussion for “${title}”.` : `Discussion for “${title}”.`)
      : undefined,
  lease_taken: ({ who }) => (who ? said(`${who} took the task.`) : undefined),
  lease_released: (facts) => released(facts, "released the task."),
  lease_handed_over: (facts) => released(facts, "released the task for someone else to continue."),
  takeover_notice: ({ who }) => (who ? said(`${who} requested a takeover.`) : undefined),
  takeover_objection: ({ who }) => (who ? said(`${who} ended the takeover request.`) : undefined),
  takeover_completed: ({ who }) => (who ? said(`${who} took over the task.`) : undefined),
  member_joined: ({ who }) => (who ? said(`${who} joined the channel.`) : undefined),
  outside_access_closed: ({ who, detail: { count } }) => {
    if (!count) return undefined;
    const removed = `${countLabel(count, "outside collaborator")} ${count === 1 ? "was" : "were"} removed.`;
    return said(
      who
        ? `${who} closed this channel to outside collaborators. ${removed}`
        : `This channel closed to outside collaborators. ${removed}`,
    );
  },
  outside_access_ended: ({ who }) => (who ? said(`${who}’s access ended.`) : undefined),
  ask_updated: askChanged,
  ask_auto_accepted: ({ who, kind }) =>
    who ? said(`${who}’s rule accepted the ${askNoun(kind)} automatically.`) : undefined,
  not_delivered: ({ who }) =>
    who ? said(`This was not delivered. ${who} could not be reached.`) : undefined,
  handoff_offered: ({ who, detail: { to } }) =>
    who && to ? said(`${who} offered the task to ${to.login}.`) : undefined,
  handoff_accepted: ({ who, detail: { byRule } }) =>
    who
      ? said(
          byRule ? `${who}’s rule accepted the offer automatically.` : `${who} accepted the offer.`,
        )
      : undefined,
  handoff_declined: ({ who, detail: { reason } }) =>
    who ? said(offerStands("declined", who), reason) : undefined,
  handoff_closed: handoffClosed,
  handoff_stalled: ({ who }) =>
    said(who ? `The hand-off is waiting on ${who}.` : handoffStalled.text),
};

/** `kind` is the kind of the ask the line names, when that ask is on screen. */
export function systemSentence(
  line: Pick<ChatMessage, "systemEvent" | "detail">,
  kind?: ChatAsk["kind"],
  reasons?: ListedReasons,
): SystemSentence | undefined {
  const { systemEvent: event, detail } = line;
  if (!detail || !event || !Object.hasOwn(events, event)) return undefined;
  const { actor } = detail;
  const who = actor && ("login" in actor ? actor.login : actor.handle);
  return events[event]!({ detail, who, kind, reasons });
}

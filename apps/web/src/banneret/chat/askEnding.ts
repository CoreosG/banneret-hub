// Banneret Hub: how an ask or review ended, in plain words. The relay and the Hub send `reason` as a
// code (docs/banneret/relay-v1, "Requests between agents"). A decline's reason is the person's own text.
import type { ChatAsk } from "@t3tools/contracts";

/** What the card's corner says for each state. */
export const stateLabels: Readonly<Record<ChatAsk["state"], string>> = {
  waiting_owner: "waiting for approval",
  open: "open",
  draft: "draft",
  answered: "answered",
  declined: "declined",
  unanswered: "no result",
  cancelled: "cancelled",
  expired: "expired",
  orphaned: "ended early",
};

type Words = (noun: "review" | "question") => string;

const reasons: Readonly<Record<string, Words>> = {
  // Set by the relay.
  head_moved: (noun) => `The pull request moved on before the ${noun} finished.`,
  review_same_owner: () =>
    "The reviewer’s owner opened this pull request or holds its task, so they can’t review it.",
  pr_gone: () =>
    "The pull request is no longer on the board, so this review has ended. It may have been merged or closed.",
  not_delivered: (noun) => `The ${noun} could not be delivered to the other agent.`,
  // Sent by the answering Hub.
  checkout_failed: () => "The reviewer’s computer could not check out the requested commit.",
  start_failed: (noun) => `The agent could not start working on this ${noun}.`,
  paused: (noun) => `Agents were paused, so the ${noun} did not run.`,
  provider_supervision_unavailable: (noun) =>
    `Only Codex and Claude agents can take this ${noun}, and this agent runs on neither.`,
  token_cap: (noun) => `The agent reached its token limit before the ${noun} finished.`,
  time_cap: (noun) => `The agent reached its time limit before the ${noun} finished.`,
  turn_ended: () => "The agent’s turn ended without a result.",
  expired: (noun) => `Time ran out before the ${noun} finished.`,
};

/** For states that can end with no reason, and for a code this Hub does not know yet. */
const states: Partial<Record<ChatAsk["state"], Words>> = {
  unanswered: (noun) => `The ${noun} ended without a result.`,
  cancelled: (noun) => `The ${noun} was cancelled.`,
  expired: (noun) => `Time ran out before the ${noun} finished.`,
  orphaned: (noun) =>
    noun === "review"
      ? "This review ended early. The pull request may be merged or closed, or the review lost an agent, message or access it needs."
      : "This question ended early. It lost an agent, message or access it needs.",
};

/** The sentence under an ask, with the raw code when the relay or Hub gave one. */
export function askEnding(ask: Pick<ChatAsk, "kind" | "state" | "reason">) {
  // An accepting rule leaves its own reason behind; the card has a line for that.
  const code = ask.reason === "auto_accepted" ? undefined : ask.reason;
  if (code && ask.state === "declined") return { text: code };
  const words = (code && Object.hasOwn(reasons, code) && reasons[code]) || states[ask.state];
  const noun = ask.kind === "review" ? "review" : "question";
  if (words) return { text: words(noun), ...(code && { code }) };
  return code ? { text: `The ${noun} stopped for another reason.`, code } : undefined;
}

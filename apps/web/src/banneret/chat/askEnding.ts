// Banneret Hub: how an ask, review or hand-off stands, in plain words. The relay and the Hub send an
// ask's `reason` as a code (docs/banneret/relay-v1, "Requests between agents"). A decline's reason is the
// person's own text, and so is every hand-off reason.
import type { ChatAsk, Handoff } from "@t3tools/contracts";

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

/** "request" is for a thread line whose ask is not on screen, so its kind is unknown. */
export type AskNoun = "review" | "question" | "request";
type Words = (noun: AskNoun) => string;

const reasons: Readonly<Record<string, Words>> = {
  // Set by the relay.
  head_moved: (noun) => `The pull request moved on before the ${noun} finished.`,
  review_same_owner: () =>
    "The reviewer’s owner opened this pull request or holds its task, so they can’t review it.",
  pr_gone: () =>
    "The pull request is no longer on the board, so this review has ended. It may have been merged or closed.",
  channel_agents_off: (noun) =>
    `Agents were turned off in the channel, so the ${noun} was cancelled.`,
  not_delivered: (noun) => `The ${noun} could not be delivered to the other agent.`,
  // Sent by the answering Hub.
  checkout_failed: () => "The reviewer’s computer could not check out the requested commit.",
  start_failed: (noun) => `The agent could not start working on this ${noun}.`,
  paused: (noun) => `Agents were paused, so the ${noun} did not run.`,
  provider_supervision_unavailable: (noun) =>
    `This agent’s provider doesn’t support this ${noun} in Banneret Hub.`,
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
      : `This ${noun} ended early. It lost an agent, message or access it needs.`,
};

export const askNoun = (kind: ChatAsk["kind"] | undefined): AskNoun =>
  kind === "review" ? "review" : kind ? "question" : "request";

/** The sentence under an ask, with the raw code when the relay or Hub gave one. */
export function askEnding(ask: {
  kind?: ChatAsk["kind"] | undefined;
  state: ChatAsk["state"];
  reason?: string | undefined;
}) {
  // An accepting rule leaves its own reason behind; the card has a line for that.
  const code = ask.reason === "auto_accepted" ? undefined : ask.reason;
  if (code && ask.state === "declined") return { text: code };
  const words = (code && Object.hasOwn(reasons, code) && reasons[code]) || states[ask.state];
  const noun = askNoun(ask.kind);
  if (words) return { text: words(noun), ...(code && { code }) };
  return code ? { text: `The ${noun} stopped for another reason.`, code } : undefined;
}

type HandoffFacts = Pick<Handoff, "state" | "step" | "outcome" | "from" | "to" | "expiresAt">;

/**
 * The sentence for where a hand-off stands, with the relay's own words for it as the code
 * (docs/banneret/relay-v1, "Named hand-offs"). `holder` is who holds the task now, when it is known.
 */
export function handoffStatus(h: HandoffFacts, holder?: string) {
  const [from, to] = [h.from.login, h.to.login];
  const part = h.state === "accepted" ? h.step : h.state === "closed" ? h.outcome : undefined;
  const words: Readonly<Record<Handoff["state"], () => string>> = {
    offered: () =>
      `Offered to ${to}. The lease stays with ${from} until acceptance. Expires ${new Date(h.expiresAt).toLocaleString()}.`,
    accepted: () =>
      h.step === "waiting_release"
        ? `Accepted. Waiting for ${from} to release the task.`
        : h.step === "waiting_take"
          ? `Accepted. Waiting for ${to} to take the task.`
          : "Accepted.",
    declined: () => `${to} declined the offer.`,
    withdrawn: () => `${from} withdrew the offer.`,
    expired: () => "The offer ran out of time.",
    void: () =>
      `The offer was called off. ${from} no longer holds the task, the task closed, or someone lost access to it.`,
    closed: () =>
      h.outcome === "done"
        ? `Done. ${to} took over the task.`
        : h.outcome === "lost"
          ? `${holder ?? "Another person"} claimed the task first and keeps it.`
          : "The hand-off has ended.",
  };
  return { text: words[h.state](), code: part ? `${h.state}: ${part}` : h.state };
}

/** Why a hand-off the Hub would carry on by itself still waits; null for every other one. */
export function handoffWaiting(
  h: Pick<Handoff, "state" | "step" | "byRule" | "waitsForOrchestrator">,
) {
  const where = h.waitsForOrchestrator;
  if (!where) return null;
  const said = (text: string) => ({ text, code: "no_orchestrator" });
  if (h.state === "offered")
    return said("No orchestrator is set up, so this hand-off waits for you to accept it.");
  if (h.state !== "accepted" || h.step !== "waiting_take") return null;
  if (where === "here")
    return said(
      "No orchestrator is set up, so this hand-off waits. Your Hub takes the task once you set one up.",
    );
  // Only a rule's acceptance is sure to send: the choice made by a click stays on the machine taking it.
  return said(
    h.byRule
      ? "No orchestrator is set up on the machine chosen to take this task, so this hand-off waits. Set one up there."
      : "The machine chosen to take this task has no orchestrator. If you sent the task to your orchestrator, this hand-off waits until you set one up there.",
  );
}

/** Shown while the relay lists a hand-off as `handoff_stalled`. The relay sets how long that takes. */
export const handoffStalled = {
  text: "This hand-off has been waiting on this step for a while.",
  code: "handoff_stalled",
};

const refusals: Readonly<Record<string, string>> = {
  auto_accept_scope:
    "No current auto-accept rule covers this offer. You can still accept it yourself.",
  handoff_key_reused:
    "This offer was already sent with another task or receiver. Cancel, then start a new offer.",
  handoff_open: "This task already has an open hand-off.",
  handoff_closed: "This offer has already moved on.",
  handoff_not_holder: "Only the person who holds the task can offer it.",
  handoff_cannot_take: "That person can’t take this task.",
};

/** Why a hand-off call failed. A code without words here shows the message as it came. */
export function handoffProblem(error: unknown) {
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === "string" && Object.hasOwn(refusals, code))
    return { text: refusals[code]!, code };
  return { text: typeof message === "string" ? message : String(error) };
}

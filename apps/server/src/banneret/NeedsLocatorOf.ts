// Banneret Hub: the source a Needs you item opens (docs/hub/prd/PRD-ORCH-thread-header.md, part C), derived from the
// fields the item already holds. Pure, so the relay reshape and the local approval list share it.
import type { BanneretFeedNeedsItem, NeedsLocator } from "@t3tools/contracts";

const inline: NeedsLocator = { kind: "inline" };
const linkOf = (url: string | undefined): NeedsLocator =>
  url === undefined ? inline : { kind: "link", url };

/** The source a relay Needs item opens, from the fields it holds. An item with nothing to open is inline. */
export function locatorForNeedsItem(item: Omit<BanneretFeedNeedsItem, "locator">): NeedsLocator {
  const thread = item.deepLink?.threadId;
  const environmentId = item.deepLink?.environmentId;
  if (item.kind === "approval_request") return { kind: "approvalRequest", fingerprint: item.id };
  const read = item.chatRead;
  if (read !== undefined)
    return {
      kind: "message",
      conversationId: read.conversationId,
      ...(read.threadRootId === undefined ? {} : { threadRootId: read.threadRootId }),
      seq: read.seq,
    };
  switch (item.kind) {
    case "thread_question":
      if (thread !== undefined && environmentId !== undefined)
        return {
          kind: "threadQuestion",
          environmentId,
          threadId: thread,
          questionId: item.id,
          at: item.createdAt,
        };
      break;
    case "thread_approval":
      if (thread !== undefined && environmentId !== undefined)
        return {
          kind: "approval",
          scope: "thread",
          environmentId,
          threadId: thread,
          approvalId: item.id,
          at: item.createdAt,
        };
      break;
    case "chat_ask":
    case "review_request": {
      const askId = item.ask?.id ?? item.askId;
      if (askId !== undefined)
        return {
          kind: "ask",
          askId,
          ...(item.conversationId === undefined ? {} : { conversationId: item.conversationId }),
        };
      break;
    }
    case "chat_join_requests":
      if (item.conversationId !== undefined)
        return { kind: "joinRequests", conversationId: item.conversationId };
      break;
    case "agent_inbox":
      if (item.handleId !== undefined) return { kind: "agentInbox", handleId: item.handleId };
      break;
    case "handoff_offer":
    case "handoff_stalled":
    case "handoff_waiting":
      if (item.handoffId !== undefined) return { kind: "handoff", handoffId: item.handoffId };
      break;
    case "review_question":
      if (item.personaRequestId !== undefined)
        return { kind: "personaRequest", requestId: item.personaRequestId };
      break;
    case "pull_request":
    case "pr_approval":
    case "waiting_for_approver":
    case "promotion":
      if (item.url !== undefined) return { kind: "pullRequest", url: item.url };
      break;
    default:
  }
  if (thread !== undefined && environmentId !== undefined)
    return { kind: "thread", environmentId, threadId: thread };
  return linkOf(item.url);
}

/** A held exact call opens its approval card, in the thread that made it. */
export const callApprovalLocator = (
  environmentId: string,
  call: { readonly id: string; readonly threadId: string },
): Extract<NeedsLocator, { kind: "approval" }> => ({
  kind: "approval",
  scope: "call",
  environmentId,
  threadId: call.threadId,
  approvalId: call.id,
});

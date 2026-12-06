import { expect, it } from "@effect/vitest";
import type { NeedsLocator } from "@t3tools/contracts";

import { locatorForNeedsItem } from "./NeedsLocatorOf.ts";
import { reshapeToday } from "./relay/RelayFeed.ts";

const base = { id: "n1", title: "t", createdAt: "2026-12-06T10:00:00Z" } as const;
const deepLink = { environmentId: "env-1", threadId: "thread-1" };

const cases: ReadonlyArray<readonly [string, Record<string, unknown>, NeedsLocator]> = [
  [
    "a mention opens its channel at the message",
    { kind: "mention", chatRead: { conversationId: "c1", seq: 42 } },
    { kind: "message", conversationId: "c1", seq: 42 },
  ],
  [
    "a mention in a thread opens the thread at the message",
    { kind: "mention", chatRead: { conversationId: "c1", threadRootId: "m0", seq: 7 } },
    { kind: "message", conversationId: "c1", threadRootId: "m0", seq: 7 },
  ],
  [
    "a direct message opens at the message",
    { kind: "agent_message", chatRead: { conversationId: "dm1", seq: 3 } },
    { kind: "message", conversationId: "dm1", seq: 3 },
  ],
  [
    "a subagent question opens the thread at the question",
    { kind: "thread_question", deepLink },
    {
      kind: "threadQuestion",
      environmentId: "env-1",
      threadId: "thread-1",
      questionId: "n1",
      at: base.createdAt,
    },
  ],
  [
    "a thread approval opens the approval card",
    { kind: "thread_approval", deepLink },
    {
      kind: "approval",
      scope: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
      approvalId: "n1",
      at: base.createdAt,
    },
  ],
  [
    "a review request opens the ask",
    { kind: "review_request", askId: "a1", conversationId: "c1" },
    { kind: "ask", askId: "a1", conversationId: "c1" },
  ],
  ["a chat ask opens the ask", { kind: "chat_ask", conversationId: "c1" }, { kind: "inline" }],
  [
    "a pull request review opens the pull request",
    { kind: "pr_approval", url: "https://github.com/acme/app/pull/9" },
    { kind: "pullRequest", url: "https://github.com/acme/app/pull/9" },
  ],
  [
    "a persona request review opens the request",
    { kind: "review_question", personaRequestId: "p1" },
    { kind: "personaRequest", requestId: "p1" },
  ],
  [
    "a company approval request opens its card",
    { kind: "approval_request", id: "a".repeat(64) },
    { kind: "approvalRequest", fingerprint: "a".repeat(64) },
  ],
  [
    "a hand-off opens the hand-off",
    { kind: "handoff_offer", handoffId: "h1" },
    { kind: "handoff", handoffId: "h1" },
  ],
  [
    "join requests open the channel's requests",
    { kind: "chat_join_requests", conversationId: "c9", count: 2 },
    { kind: "joinRequests", conversationId: "c9" },
  ],
  [
    "an agent inbox opens the agent",
    { kind: "agent_inbox", handleId: "h2", count: 1 },
    { kind: "agentInbox", handleId: "h2" },
  ],
  [
    "an item in a thread with nothing more named opens the thread",
    { kind: "recommendation", deepLink },
    { kind: "thread", environmentId: "env-1", threadId: "thread-1" },
  ],
  [
    "an item with a link opens it",
    { kind: "health", url: "https://status.example.com/a" },
    { kind: "link", url: "https://status.example.com/a" },
  ],
  [
    "an unknown kind with nothing to open is its own place",
    { kind: "future_kind" },
    { kind: "inline" },
  ],
];

it.each(cases)("%s", (_name, fields, expected) => {
  const body = {
    generatedAt: "2026-12-06T10:00:00Z",
    needsYou: { state: "ok", items: [{ ...base, ...fields }], notMeasured: [] },
  };
  // Through the relay reshape, as the Hub serves it: every item carries a locator.
  const [item] = reshapeToday(body, () => undefined)!.needsYou.items;
  expect(item!.locator).toEqual(expected);
  expect(locatorForNeedsItem({ ...base, kind: String(fields.kind), ...fields } as never)).toEqual(
    expected,
  );
});

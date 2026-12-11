// Banneret Hub: the Needs you rows of the Orchestrator surface. Each row opens its source directly and
// is never answered here: an exact-call approval, a question, a mention and a review each open the place
// that holds them. `needsSource` is the one seam: it reads the item as the relay and the machine give
// it today, and is replaced by the Needs you locator when that exists.
import type { BanneretFeedNeedsItem, BanneretRecipeRun, CallApproval } from "@t3tools/contracts";

import { chatHref } from "../chat/chatLinks";
import { deepLinkTarget, needsKindLabel } from "../relayFeed.logic";
import type { WorkflowQuestionNeed } from "../workflowQuestionNeeds.logic";

export type NeedsSource =
  | {
      readonly kind: "thread";
      readonly environmentId: string;
      readonly threadId: string;
      /** A held call among several in the thread: the thread opens at its card. */
      readonly callId?: string;
    }
  | {
      readonly kind: "chat";
      readonly href: string;
      readonly conversationId: string;
      readonly threadRootId?: string;
      /** The read position the item names: in a thread, the message it points at. */
      readonly seq?: number;
    }
  | { readonly kind: "recipeDraft"; readonly conversationId: string; readonly deliveryId: string }
  | { readonly kind: "workflow"; readonly environmentId: string; readonly runId: string }
  | { readonly kind: "unavailable" }
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "elsewhere"; readonly machine: string }
  | { readonly kind: "gone" };

export interface NeedsRow {
  readonly id: string;
  /** The relay's kind, or `held_call` and `thread_question` for rows this machine makes. */
  readonly kind: string;
  readonly label: string;
  readonly title: string;
  readonly meta: string;
  readonly at: string;
  readonly quote?: string | undefined;
  readonly source: NeedsSource;
}

export interface Knows {
  readonly environment: (environmentId: string) => boolean;
  /** Whether the thread is this workspace's here, another's or hidden, or not loaded. */
  readonly thread: (environmentId: string, threadId: string) => "here" | "other" | "absent";
}

/** Where a relay item opens, from what the item names. */
export function needsSource(item: BanneretFeedNeedsItem, knows: Knows): NeedsSource {
  if (item.chatRead)
    return {
      kind: "chat",
      href: chatHref(item.chatRead.conversationId, item.chatRead.threadRootId),
      conversationId: item.chatRead.conversationId,
      ...(item.chatRead.threadRootId ? { threadRootId: item.chatRead.threadRootId } : {}),
      seq: item.chatRead.seq,
    };
  const environmentKnown = item.deepLink ? knows.environment(item.deepLink.environmentId) : false;
  const place =
    item.deepLink?.threadId !== undefined && environmentKnown
      ? knows.thread(item.deepLink.environmentId, item.deepLink.threadId)
      : "absent";
  // A thread on this machine that belongs to another workspace is never offered, whatever the item says.
  if (place === "other") return { kind: "unavailable" };
  const target = deepLinkTarget({
    deepLink: item.deepLink,
    url: item.url,
    environmentKnown,
    threadKnown: place === "here",
  });
  return target.kind === "none" ? { kind: "gone" } : target;
}

export function feedRows(items: ReadonlyArray<BanneretFeedNeedsItem>, knows: Knows): NeedsRow[] {
  return items.flatMap((item) => {
    const source = needsSource(item, knows);
    return source.kind === "unavailable"
      ? []
      : [
          {
            id: `relay:${item.id}`,
            kind: item.kind,
            label:
              item.chatRead && item.kind === "agent_message"
                ? "Direct message"
                : needsKindLabel(item.kind),
            title: item.title,
            meta: item.from ? `From ${item.from.login}` : "",
            at: item.createdAt,
            source,
          },
        ];
  });
}

/** A held exact call opens the approval card in the thread that made it. */
export function heldCallRows(
  environmentId: string,
  calls: ReadonlyArray<CallApproval>,
): NeedsRow[] {
  return calls
    .filter((call) => call.state === "pending")
    .map((call) => ({
      id: `call:${environmentId}:${call.id}`,
      kind: "held_call",
      label: "Approval",
      title: `Allow ${call.name}`,
      meta: `Exact call, held · ${call.threadTitle}`,
      at: new Date(call.created).toISOString(),
      source: { kind: "thread", environmentId, threadId: call.threadId, callId: call.id },
    }));
}

const waitingKinds = {
  question: { kind: "thread_question", label: "Question", meta: "Opens at the question" },
  approval: { kind: "thread_approval", label: "Approval", meta: "Opens at the question" },
  // A background wait has no card in the thread to open at.
  wait: { kind: "thread_question", label: "Waiting", meta: "Opens the thread" },
} as const;

/** The orchestrator's child threads that wait on the person. */
export function waitingThreadRows(
  environmentId: string,
  threads: ReadonlyArray<{
    readonly threadId: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly kind: keyof typeof waitingKinds;
  }>,
): NeedsRow[] {
  return threads.map(({ threadId, title, updatedAt, kind }) => ({
    id: `thread:${threadId}`,
    ...waitingKinds[kind],
    title: `${title} is waiting for you`,
    at: updatedAt,
    source: { kind: "thread", environmentId, threadId },
  }));
}

/** A workflow question opens its row in Workflows. */
export function workflowQuestionRows(questions: ReadonlyArray<WorkflowQuestionNeed>): NeedsRow[] {
  return questions.map(({ id, environmentId, runId, title, runTitle, askedAt }) => ({
    id: `workflow:${id}`,
    kind: "workflow_question",
    label: "Question",
    title,
    meta: `Workflow · ${runTitle}`,
    at: askedAt,
    source: { kind: "workflow", environmentId, runId },
  }));
}

export function recipeDraftRows(runs: readonly BanneretRecipeRun[]): NeedsRow[] {
  return runs
    .filter((run) => run.state === "kept")
    .map((run) => ({
      id: `recipe:${run.deliveryId}`,
      kind: "recipe_draft",
      label: "Recipe draft",
      title: run.recipeName,
      meta: "Agents lane",
      quote: run.invocation?.text,
      at: run.createdAt,
      source: {
        kind: "recipeDraft",
        conversationId: run.conversationId,
        deliveryId: run.deliveryId,
      },
    }));
}

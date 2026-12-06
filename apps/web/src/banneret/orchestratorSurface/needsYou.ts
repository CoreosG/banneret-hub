// Banneret Hub: the Needs you rows of the Orchestrator surface. Each row opens its source directly and
// is never answered here: an exact-call approval, a question, a mention and a review each open the place
// that holds them. `needsSource` is the one seam: it reads the item as the relay and the machine give
// it today, and is replaced by the Needs you locator when that exists.
import type { BanneretFeedNeedsItem, CallApproval } from "@t3tools/contracts";

import { chatHref } from "../chat/chatLinks";
import { deepLinkTarget, needsKindLabel } from "../relayFeed.logic";

export type NeedsSource =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "chat"; readonly href: string }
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
  readonly source: NeedsSource;
}

export interface Knows {
  readonly environment: (environmentId: string) => boolean;
  readonly thread: (environmentId: string, threadId: string) => boolean;
}

/** Where a relay item opens, from what the item names. */
export function needsSource(item: BanneretFeedNeedsItem, knows: Knows): NeedsSource {
  if (item.chatRead)
    return {
      kind: "chat",
      href: chatHref(item.chatRead.conversationId, item.chatRead.threadRootId),
    };
  const target = deepLinkTarget({
    deepLink: item.deepLink,
    url: item.url,
    environmentKnown: item.deepLink ? knows.environment(item.deepLink.environmentId) : false,
    threadKnown:
      item.deepLink?.threadId !== undefined
        ? knows.thread(item.deepLink.environmentId, item.deepLink.threadId)
        : false,
  });
  return target.kind === "none" ? { kind: "gone" } : target;
}

export function feedRows(items: ReadonlyArray<BanneretFeedNeedsItem>, knows: Knows): NeedsRow[] {
  return items.map((item) => ({
    id: `relay:${item.id}`,
    kind: item.kind,
    label:
      item.chatRead && item.kind === "agent_message" ? "Direct message" : needsKindLabel(item.kind),
    title: item.title,
    meta: item.from ? `From ${item.from.login}` : "",
    at: item.createdAt,
    source: needsSource(item, knows),
  }));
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
      at: new Date(call.expiresAt).toISOString(),
      source: { kind: "thread", environmentId, threadId: call.threadId },
    }));
}

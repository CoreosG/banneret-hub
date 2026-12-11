// Banneret Hub: a sent message is stored masked, and the agent gets it as sent. What was sent is
// held in memory only, so one still undelivered when the Hub restarts goes as it was stored.
import { canonicalJsonDigest, type OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import * as Context from "effect/Context";

import { UNCHECKED_NOTICE, WITHHELD_NOTICE } from "./localSecretPolicy.ts";

type Message = Pick<OrchestrationV2ConversationMessage, "threadId" | "id" | "text" | "context">;
type Words = Pick<Message, "text" | "context">;

export const NOT_KEPT_FAILURE =
  "The Hub did not keep this message's text, because it held or may have held a secret. Send it again.";

/** Nothing is left of the message to give an agent. */
export const notKept = (message: Pick<Message, "text">) =>
  message.text === WITHHELD_NOTICE || message.text === UNCHECKED_NOTICE;

const keyOf = (message: Message) => `${message.threadId}\n${message.id}`;

const sameContext = (left: Words["context"], right: Words["context"]) =>
  left === right || canonicalJsonDigest(left ?? null) === canonicalJsonDigest(right ?? null);

const sizeOf = ({ text, context }: Words) =>
  text.length + (context === undefined ? 0 : JSON.stringify(context).length);

/**
 * Holds at most `limit` messages of `maxLength` characters together; the oldest goes first. One
 * that is longer than that on its own is not held.
 */
export function makeSentMessages(limit = 200, maxLength = 20_000_000) {
  const held = new Map<
    string,
    { readonly sent: Words; readonly stored: Words; readonly length: number }
  >();
  let length = 0;
  const drop = (key: string) => {
    length -= held.get(key)?.length ?? 0;
    held.delete(key);
  };
  // A part still in its stored form stands for the part as it was sent.
  const asSent = <A extends Message>(message: A): A => {
    const entry = held.get(keyOf(message));
    if (!entry) return message;
    const text = message.text === entry.stored.text ? entry.sent.text : message.text;
    const context = sameContext(message.context, entry.stored.context)
      ? entry.sent.context
      : message.context;
    return text === message.text && context === message.context
      ? message
      : { ...message, text, ...(context === undefined ? {} : { context }) };
  };
  return {
    asSent,
    /** Takes each sent message as it is being written and as it will be stored. */
    hold: (incoming: Message, stored: Message): void => {
      // A requeue or an edit writes stored parts back, which must not replace what was sent.
      const sent = asSent(incoming);
      const key = keyOf(incoming);
      drop(key);
      if (sent.text === stored.text && sameContext(sent.context, stored.context)) return;
      const entry = {
        sent: { text: sent.text, context: sent.context },
        stored: { text: stored.text, context: stored.context },
        length: sizeOf(sent) + sizeOf(stored),
      };
      if (entry.length > maxLength) return;
      held.set(key, entry);
      length += entry.length;
      for (const oldest of held.keys()) {
        if (held.size <= limit && length <= maxLength) break;
        drop(oldest);
      }
    },
    /** A deleted thread's messages will not be delivered. */
    forget: (threadId: Message["threadId"]): void => {
      for (const key of held.keys()) if (key.startsWith(`${threadId}\n`)) drop(key);
    },
  };
}

export class SentMessages extends Context.Reference<ReturnType<typeof makeSentMessages>>(
  "banneret/SentMessages",
  { defaultValue: () => makeSentMessages() },
) {}

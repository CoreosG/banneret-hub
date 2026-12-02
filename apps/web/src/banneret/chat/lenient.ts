import {
  lenientAsks,
  lenientMessages,
  lenientThread,
  type ChatAsks,
  type ChatMessages,
  type ChatThread,
  type LenientPage,
} from "@t3tools/contracts";

// A stored item the Hub cannot read (an ask saved in an older shape) is left out of its page, so the
// other messages still show. Each bad item is logged once.
const logged =
  <P>(read: (body: unknown) => LenientPage<P>, what: string) =>
  (body: unknown): P => {
    const result = read(body);
    if (result.fresh.length)
      console.warn("Left out " + what + " this Hub cannot read: " + result.fresh.join(", "));
    return result.page;
  };

export const decodeAsksPage: (body: unknown) => ChatAsks = logged(lenientAsks, "asks");
export const decodeMessagesPage: (body: unknown) => ChatMessages = logged(
  lenientMessages,
  "messages",
);
export const decodeThreadPage: (body: unknown) => ChatThread = logged(
  lenientThread,
  "thread messages",
);

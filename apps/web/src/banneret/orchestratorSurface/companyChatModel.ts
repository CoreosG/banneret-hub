// Banneret Hub: the plain facts company chat in the Orchestrator surface counts and names.
import type { ChatConversation } from "@t3tools/contracts";

/** What waits in the person's conversations: every unread message, a mention counted at least once. */
export const waitingCount = (chats: ReadonlyArray<Pick<ChatConversation, "kind" | "me">>): number =>
  chats.reduce(
    (sum, chat) => sum + Math.max(chat.me.unread, chat.kind === "channel" ? chat.me.mentions : 0),
    0,
  );

// Banneret Hub: where the Chats screen's links go.
import { RECIPE_ORIGINAL_ASK_FIELD, type ChatMessage } from "@t3tools/contracts";
import type { ChatTab } from "./chats.logic";

/** The Chats screen on a tab. Joined is the default, so its address names none. */
export const chatsHref = (tab: ChatTab = "joined", dialog?: "channel" | "dm") => {
  const query = new URLSearchParams();
  if (tab !== "joined") query.set("tab", tab);
  if (dialog) query.set("new", dialog);
  return "/chats" + (query.size ? "?" + query : "");
};

/** A channel or direct message, scrolled to a thread root or one message. */
export const chatHref = (id: string, root?: string, message?: string) => {
  const query = new URLSearchParams();
  if (root) query.set("thread", root);
  if (message) query.set("message", message);
  return "/channels/" + encodeURIComponent(id) + (query.size ? "?" + query : "");
};

/** A generated recipe card carries the source message id in its fields, since relay card URLs
 * only support HTTPS and relay task links. Use the Hub's own thread anchor for that field.
 */
export function recipeOriginalAskHref(
  message: Pick<ChatMessage, "author" | "card" | "conversationId" | "threadRootId">,
  field: { label: string; value: string },
) {
  if (
    message.author.kind !== "agent" ||
    message.author.provider !== "recipe" ||
    message.card?.title !== "Recipe run" ||
    field.label !== RECIPE_ORIGINAL_ASK_FIELD ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(field.value)
  ) {
    return undefined;
  }
  return chatHref(message.conversationId, message.threadRootId, field.value);
}

export const recipeSetupHref = (conversationId: string, threadId: string) =>
  chatHref(conversationId) + "?" + new URLSearchParams({ recipeSetup: threadId });

export const recipeDraftHref = (conversationId: string, deliveryId: string) =>
  chatHref(conversationId) + "?" + new URLSearchParams({ recipeDraft: deliveryId });

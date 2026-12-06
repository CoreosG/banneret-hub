// Banneret Hub: where the Chats screen's links go.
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

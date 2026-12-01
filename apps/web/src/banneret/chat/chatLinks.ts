// Banneret Hub: where the Chats screen's links go.
import type { ChatTab } from "./chats.logic";

/** The Chats screen on a tab. Joined is the default, so its address names none. */
export const chatsHref = (tab: ChatTab = "joined", dialog?: "channel" | "dm") => {
  const query = new URLSearchParams();
  if (tab !== "joined") query.set("tab", tab);
  if (dialog) query.set("new", dialog);
  return "/chats" + (query.size ? "?" + query : "");
};

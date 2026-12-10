// Banneret Hub: where each chat belongs (a sidebar pin or one tab of the Chats screen), what it
// counts, and what its row offers. Pure rules; the relay decides every right again.
import type { Admission, ChatConversation } from "@t3tools/contracts";

import { conversationTitle } from "./client";

type Channel = Extract<ChatConversation, { kind: "channel" }>;

export const CHAT_TABS = ["joined", "browse", "dms", "archived"] as const;
export type ChatTab = (typeof CHAT_TABS)[number];
export type ChatBadges = Readonly<Record<ChatTab, number>>;

/** The one tab a chat is listed on. A public channel the person has not joined is on Browse. */
export function chatTab(chat: ChatConversation): ChatTab {
  if (chat.archived) return "archived";
  if (chat.kind === "dm") return "dms";
  return chat.me.member ? "joined" : "browse";
}

/** Whether the sidebar shows the chat. An archived pin keeps its pin but leaves the sidebar. */
const inSidebar = (chat: ChatConversation) => chat.me.pin !== undefined && !chat.archived;

/** The sidebar's chats, in the order they were pinned. */
export const pinnedChats = (chats: ReadonlyArray<ChatConversation>) =>
  chats.filter(inSidebar).toSorted((a, b) => a.me.pin! - b.me.pin!);

/** What a chat the sidebar does not show adds to All chats: mentions, and all of a DM's unread. */
function unseen(chat: ChatConversation) {
  if (inSidebar(chat)) return 0;
  return chat.kind === "dm" ? chat.me.unread : chat.me.mentions;
}

/** Each tab's share of the All chats badge. */
export function chatBadges(chats: ReadonlyArray<ChatConversation>): ChatBadges {
  const badges = { joined: 0, browse: 0, dms: 0, archived: 0 };
  for (const chat of chats) badges[chatTab(chat)] += unseen(chat);
  return badges;
}

export const allChatsCount = (chats: ReadonlyArray<ChatConversation>) =>
  chats.reduce((sum, chat) => sum + unseen(chat), 0);

/** The tab All chats opens: the first with a badge, the person's own chats first. */
export const firstBadgedTab = (badges: ChatBadges): ChatTab =>
  (["joined", "dms", "browse", "archived"] as const).find((tab) => badges[tab] > 0) ?? "joined";

export interface RowBadge {
  readonly text: string;
  /** Blue: a mention, or an unread DM. Otherwise a quiet unread count. */
  readonly mention: boolean;
  readonly label: string;
}

/** One badge per row. */
export function rowBadge(chat: ChatConversation): RowBadge | null {
  const { mentions, unread } = chat.me;
  if (chat.kind === "channel" && mentions > 0)
    return {
      text: "@" + mentions,
      mention: true,
      label: mentions === 1 ? "1 unread mention" : mentions + " unread mentions",
    };
  return unread > 0
    ? { text: String(unread), mention: chat.kind === "dm", label: unread + " unread" }
    : null;
}

/** The sidebar's dots leave muted chats out. The Chats screen still counts them. */
export const sidebarAllChatsCount = (chats: ReadonlyArray<ChatConversation>) =>
  allChatsCount(chats.filter((chat) => !chat.me.muted));

export const sidebarRowBadge = (chat: ChatConversation) => (chat.me.muted ? null : rowBadge(chat));

export function sortChats(
  chats: ReadonlyArray<ChatConversation>,
  tab: ChatTab,
  login: string | undefined,
) {
  const name = (chat: ChatConversation) => conversationTitle(chat, login);
  const byName = (a: ChatConversation, b: ChatConversation) => name(a).localeCompare(name(b));
  if (tab === "browse" || tab === "archived") return chats.toSorted(byName);
  return chats.toSorted(
    (a, b) =>
      Number(b.me.mentions > 0) - Number(a.me.mentions > 0) ||
      b.lastSeq - a.lastSeq ||
      byName(a, b),
  );
}

/** A pin needs membership. A relay without the `pins` flag stores none. */
export const canPin = (chat: ChatConversation, flags: ReadonlyArray<string>) =>
  flags.includes("pins") && chat.me.member && !chat.archived;

/** DMs always notify, and only a member has notification settings. */
export const canMute = (chat: ChatConversation) =>
  chat.kind === "channel" && chat.me.member && !chat.archived;

export interface Leaver {
  readonly id: string;
  readonly admission: typeof Admission.Type;
  readonly permissions: ReadonlyArray<string>;
}

/**
 * `hidden` where the relay refuses to let the person leave; `confirm` where they could not simply
 * join again. It is `hidden` while the person's own record is missing: whether they are an
 * automatic member is not known yet.
 */
export function leaveRule(
  chat: ChatConversation,
  me: Leaver | undefined,
): "hidden" | "confirm" | "now" {
  if (!me || chat.kind === "dm" || !chat.me.member || chat.archived) return "hidden";
  const automatic =
    chat.defaultChannel === true &&
    me.admission !== "outside" &&
    me.permissions.includes("channels.seePublic");
  const lastManager = chat.managers.length === 1 && chat.managers[0]?.id === me.id;
  if (automatic || lastManager) return "hidden";
  const canReturn =
    chat.access.join === "open" &&
    (me.admission !== "outside" || chat.access.outsiders === "listed");
  return canReturn ? "now" : "confirm";
}

/**
 * The channels to suggest while the person has no pins: the relay's list when it sends one, else
 * the default channels and the board channels. Only channels the person is in or can enter.
 */
export function suggestedChannels(input: {
  /** Every channel the person can see, joined or not. */
  readonly rows: ReadonlyArray<ChatConversation>;
  /** The relay's `chat.boards` for the boards the person's role shows them; null is hidden. */
  readonly boardChannels: Readonly<Record<string, string | null>> | undefined;
  readonly configured: ReadonlyArray<string> | undefined;
  readonly flags: ReadonlyArray<string>;
  /** Whether the person has any pin, shown or not. */
  readonly pinned: boolean;
}): ReadonlyArray<Channel> {
  if (input.pinned || !input.flags.includes("pins")) return [];
  const channels = input.rows.filter((c): c is Channel => c.kind === "channel" && !c.archived);
  const names = input.configured ?? [
    ...channels.filter((c) => c.defaultChannel).map((c) => c.name),
    ...Object.values(input.boardChannels ?? {}).flatMap((name) => name ?? []),
  ];
  return [...new Set(names)].flatMap((name) => {
    const found = channels.find((c) => c.name === name);
    return found && (found.me.member || found.me.can.join || found.me.can.request) ? [found] : [];
  });
}

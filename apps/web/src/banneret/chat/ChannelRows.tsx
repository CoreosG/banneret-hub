// Banneret Hub: the sidebar's chat section. It holds All chats and the chats the person pinned;
// every other chat is on the Chats screen. A closed Company group lists only some of its rows.
import { useAtomValue } from "@effect/atom-react";
import type { ChatConversation } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { BellOffIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { InlineButton } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../../components/ui/sidebar";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { retitle, useTabsStore } from "../tabs/tabsStore";
import { listsRow, type CompanyGroupState } from "../companyGroup.logic";
import { UnreadDot } from "../sidebarMarks";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import {
  canMute,
  chatBadges,
  firstBadgedTab,
  pinnedChats,
  sidebarAllChatsCount,
  sidebarRowBadge,
} from "./chats.logic";
import { chatHref, chatsHref } from "./chatLinks";
import { useFeature } from "../featuresStore";
import { ChatIcon, pinShortcut } from "./chatParts";
import { conversationTitle, offersConversation } from "./client";
import { relayOffline, useChatActions, useChatList } from "./useChats";
import "./chat.css";

export { chatHref };

const NOTE = "shrink-0 px-2 py-1 text-sidebar-muted-foreground text-xs";

/** A chat's name in the sidebar, without the `#` its icon already shows. */
const sidebarName = (chat: ChatConversation, login: string | undefined) =>
  chat.kind === "channel" ? chat.name : conversationTitle(chat, login);

/** The sidebar's chats, read once for the Company header's mark and for the rows. */
export function useSidebarChats(enterprise: EnterpriseFeed, offered: boolean) {
  const list = useChatList(enterprise, offered);
  const flags = enterprise.feed.chatFlags ?? [];
  const chats = list.value?.filter((c) => offersConversation(c, flags));
  const pinsEnabled = useFeature(enterprise.environmentId, enterprise.workspace.id, "pinnedChats");
  const pins = pinsEnabled ? pinnedChats(chats ?? []) : [];
  const unread = sidebarAllChatsCount(chats ?? []);
  const hasUnread = unread > 0 || pins.some((chat) => sidebarRowBadge(chat) !== null);
  return { list, flags, chats, pins, unread, hasUnread };
}

export function ChannelRows({
  enterprise,
  chats: { list, flags, chats, pins, unread },
  group,
  onOpen,
}: {
  enterprise: EnterpriseFeed;
  chats: ReturnType<typeof useSidebarChats>;
  group: CompanyGroupState;
  onOpen: () => void;
}) {
  const actions = useChatActions(enterprise.target);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const login = enterprise.enrolment.me?.login;
  const offline = relayOffline(enterprise);
  const listsAllChats = listsRow(group, { active: pathname === "/chats", marked: unread > 0 });
  const listedPins = pins.filter((chat) =>
    listsRow(group, {
      active: pathname === chatHref(chat.id),
      marked: sidebarRowBadge(chat) !== null,
    }),
  );
  const tabs = useTabsStore((s) => s.tabs);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep every open chat tab's mention count current
  useEffect(() => {
    if (!list.value) return;
    for (const tab of tabs) {
      if (tab.kind !== "chat" || tab.workspaceId !== enterprise.workspace.id) continue;
      const route = new URL(tab.href, location.origin);
      const channel = list.value.find((c) => chatHref(c.id) === route.pathname);
      if (!channel) {
        if (tab.title !== "Channel unavailable") retitle(tab.id, "Channel unavailable");
        continue;
      }
      const title =
        conversationTitle(channel, login) +
        (route.searchParams.has("thread") ? " / Thread" : "") +
        (channel.me.mentions ? " (" + channel.me.mentions + ")" : "");
      if (tab.title !== title) retitle(tab.id, title);
    }
  }, [list.value, tabs, enterprise.workspace.id, login]);

  function go(href: string) {
    onOpen();
    void router.navigate({ href });
  }

  async function showMenu(chat: ChatConversation, event: MouseEvent) {
    event.preventDefault();
    const source = contextMenuSourceOf(event);
    const clicked = await readLocalApi()?.contextMenu.show(
      [
        { id: "unpin", label: "Unpin from sidebar", icon: "pin-off" },
        ...(canMute(chat) ? [{ id: "mute", label: chat.me.muted ? "Unmute" : "Mute" }] : []),
      ],
      { x: event.clientX, y: event.clientY },
      source,
    );
    if (clicked === "unpin") await actions.togglePin(chat);
    if (clicked === "mute") await actions.toggleMute(chat);
  }

  return (
    <section data-chat-sidebar aria-label="Chats" className="mt-1 flex min-h-0 flex-col">
      {listsAllChats && (
        <SidebarMenu className="shrink-0">
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={pathname === "/chats"}
              data-unread={unread > 0}
              onClick={() => go(chatsHref(firstBadgedTab(chatBadges(chats ?? []))))}
            >
              <MessagesSquareIcon />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span data-chat-name className="truncate">
                  All chats
                </span>
                {unread > 0 && (
                  <span data-chat-badge="mention" className="ml-auto flex">
                    <UnreadDot label={unread + " unread in All chats"} />
                  </span>
                )}
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      )}
      {listedPins.length > 0 && (
        // Pins take the height the thread list leaves, and scroll inside it. They keep two rows and
        // a sliver of the third, so a longer list reads as one that scrolls; a shorter one keeps
        // its own height and reserves nothing.
        <ScrollArea
          scrollFade
          scrollFadePadding={false}
          hideScrollbars
          data-chat-pins
          className={cn(
            "h-auto max-h-96 flex-[0_1_auto] [&>[data-slot=scroll-area-viewport]]:[--fade-size:1.25rem]",
            listedPins.length > 2 ? "min-h-[5.5rem]" : "min-h-fit",
          )}
        >
          <SidebarMenu aria-label="Pinned chats">
            {listedPins.map((chat) => {
              const badge = sidebarRowBadge(chat);
              return (
                <SidebarMenuItem key={chat.id}>
                  <SidebarMenuButton
                    isActive={pathname === chatHref(chat.id)}
                    aria-busy={actions.isBusy(chat.id)}
                    data-unread={chat.me.unread > 0}
                    data-offline={offline || undefined}
                    data-pin-shortcut
                    onClick={() => go(chatHref(chat.id))}
                    onContextMenu={(event) => void showMenu(chat, event)}
                    onKeyDown={(event) => {
                      openContextMenuFromKeyboard(event);
                      pinShortcut(event, keybindings, () => void actions.togglePin(chat));
                    }}
                  >
                    <ChatIcon chat={chat} />
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span data-chat-name className="truncate">
                        {sidebarName(chat, login)}
                      </span>
                      {chat.me.muted && (
                        <BellOffIcon aria-label="Muted" role="img" className="size-3 shrink-0" />
                      )}
                      {badge && (
                        <span
                          data-chat-badge={badge.mention ? "mention" : "unread"}
                          className="ml-auto flex"
                        >
                          <UnreadDot label={badge.label} />
                        </span>
                      )}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </ScrollArea>
      )}
      {list.error ? (
        <p role="alert" className={NOTE}>
          Couldn't load chats. <InlineButton onClick={list.retry}>Retry</InlineButton>
        </p>
      ) : offline ? (
        <p role="status" className={NOTE}>
          Offline. Chats may be out of date.
        </p>
      ) : group.collapsed ? null : !list.value ? (
        <p role="status" className={NOTE}>
          Loading…
        </p>
      ) : pins.length === 0 && flags.includes("pins") ? (
        <p className={NOTE}>Chats you pin show here.</p>
      ) : null}
    </section>
  );
}

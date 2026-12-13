// Banneret Hub: the Chats screen. Every chat the person can see, on four tabs with a name search;
// the sidebar shows only what they pinned. Only the list scrolls.
import { ChatConversations, type ChatConversation } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { MessageSquareIcon, PinIcon, PlusIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useFeature } from "../featuresStore";
import { relayKey } from "../enrolmentStore";
import { OwnedElsewhere } from "../OwnedElsewhere";
import { FilterBox } from "../ui/FilterBox";
import { PageHeader } from "../ui/PageHeader";
import { QuietLine } from "../ui/QuietLine";
import { LAYOUT_PAGE, RADIUS_PANEL, TEXT_SECTION } from "../ui/tokens";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { useUrlSearch } from "../useUrlSearch";
import { chatHref } from "./ChannelRows";
import { canStartDm, CreateChannelDialog, offeredTemplates, StartDmDialog } from "./ChatDialogs";
import { ChatListRow } from "./ChatListRow";
import { chatsHref } from "./chatLinks";
import {
  chatBadges,
  CHAT_TABS,
  chatTab,
  sortChats,
  suggestedChannels,
  type ChatTab,
} from "./chats.logic";
import { ChatIcon, CountPill, LeaveConfirm } from "./chatParts";
import { chatRpc, conversationTitle, offersConversation, pageItems, useChatRead } from "./client";
import { relayOffline, useChatActions, useChatEditRevision, useChatList } from "./useChats";

type Channel = Extract<ChatConversation, { kind: "channel" }>;
const decodeDirectory = Schema.decodeUnknownSync(ChatConversations);

const TAB_LABEL: Readonly<Record<ChatTab, string>> = {
  joined: "Joined",
  browse: "Browse",
  dms: "DMs",
  archived: "Archived",
};
/** What a search looked through, for the line when nothing matches. */
const SEARCHED: Readonly<Record<ChatTab, string>> = {
  joined: "joined channel",
  browse: "channel to join",
  dms: "direct message",
  archived: "archived chat",
};

export function ChatsPage() {
  const enterprise = useEnterpriseFeed();
  if (!enterprise?.feed.sectionsKnown || !enterprise.feed.sections.includes("chat"))
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden">
        <div className="p-6">
          {enterprise?.feed.elsewhere?.chat ? (
            <OwnedElsewhere capabilities={["chat"]} />
          ) : (
            <QuietLine fact="This page is unavailable." />
          )}
        </div>
      </SidebarInset>
    );
  return <ChatsView key={relayKey(enterprise.target)} enterprise={enterprise} />;
}

/** The directory: channels the person has not joined, some of them only listed to them. */
function useDirectory(enterprise: EnterpriseFeed, offered: boolean) {
  const [attempt, retry] = useState(0);
  const edits = useChatEditRevision();
  const directory = useChatRead(
    () =>
      offered
        ? pageItems(async (cursor) =>
            decodeDirectory(
              await chatRpc.run(enterprise.target, {
                kind: "directory",
                ...(cursor ? { cursor } : {}),
              }),
            ),
          )
        : Promise.resolve([]),
    [offered, enterprise.feed.chatRevision ?? 0, edits, attempt].join(":"),
  );
  return { ...directory, retry: () => retry((n) => n + 1) };
}

function ChatsView({ enterprise }: { enterprise: EnterpriseFeed }) {
  const pinsEnabled = useFeature(enterprise.environmentId, enterprise.workspace.id, "pinnedChats");
  const flags = enterprise.feed.chatFlags ?? [];
  const person = enterprise.enrolment.me;
  const login = person?.login;
  // Until the person's record arrives nothing is known about what they may leave.
  const me = person && {
    id: person.id,
    admission: person.admission,
    permissions: person.permissions,
  };
  const browsable = flags.includes("channel_access");
  const list = useChatList(enterprise);
  const directory = useDirectory(enterprise, browsable);
  const actions = useChatActions(enterprise.target);
  const router = useRouter();
  const [search, setSearch] = useUrlSearch();

  // Browse needs only the channel list: the directory adds the channels that list leaves out.
  const tabs = CHAT_TABS.filter(
    (t) => t === "archived" || flags.includes(t === "dms" ? "dms" : "channels"),
  );
  const tab = tabs.find((t) => t === search.tab) ?? tabs[0] ?? "joined";
  const query = typeof search.q === "string" ? search.q : "";

  const own = list.value?.filter((c) => offersConversation(c, flags));
  // A conversation in the person's own list wins: only it carries counts and pins.
  const known = new Set(own?.map((c) => c.id));
  const all = [
    ...(own ?? []),
    ...(directory.value?.filter((c) => offersConversation(c, flags) && !known.has(c.id)) ?? []),
  ];
  const badges = chatBadges(own ?? []);
  const loaded = list.value !== undefined && directory.value !== undefined;
  const suggested =
    pinsEnabled && tab === "joined" && !query && loaded
      ? suggestedChannels({
          rows: all,
          boardChannels: enterprise.feed.boardChannels,
          configured: enterprise.feed.chatPinSuggestions,
          flags,
          pinned: all.some((c) => c.me.pin !== undefined),
        })
      : [];
  const matches = (chat: ChatConversation) =>
    conversationTitle(chat, login).toLowerCase().includes(query.toLowerCase().replace(/^#/, ""));
  const onTab = (t: ChatTab) => all.filter((c) => chatTab(c) === t && matches(c));
  // A suggested channel is listed once, in the suggestions.
  const rows = sortChats(
    onTab(tab).filter((c) => !suggested.some((s) => s.id === c.id)),
    tab,
    login,
  );
  const elsewhere = tabs.find((t) => t !== tab && onTab(t).length > 0);
  const failed = list.error ?? directory.error;
  const offline = relayOffline(enterprise);

  const templates = offeredTemplates(enterprise);
  const mayCreate = flags.includes("channels") && templates.length > 0;
  const mayStart = flags.includes("dms") && canStartDm(enterprise);
  const dialog =
    search.new === "channel" && mayCreate
      ? "channel"
      : search.new === "dm" && mayStart
        ? "dm"
        : null;
  const closeDialog = () => setSearch({ new: undefined }, { replace: true });
  const open = (id: string) => void router.navigate({ href: chatHref(id) });
  // The finished dialog leaves the address first, so Back and the Chats tab do not reopen it.
  const openCreated = (id: string) =>
    void router.navigate({ href: chatsHref(tab), replace: true }).then(() => open(id));

  const [leaving, setLeaving] = useState<Channel>();
  const [archiving, setArchiving] = useState<Channel>();

  const showTab = (next: ChatTab) =>
    setSearch({ tab: next === "joined" ? undefined : next }, { replace: true });

  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="truncate text-muted-foreground">{enterprise.workspace.name}</span>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <span className="font-medium">Chats</span>
        </span>
      </WorkspacePageHeader>
      <div
        data-chats-page
        className="mx-auto flex min-h-0 w-full flex-1 flex-col gap-3 px-6 pt-6 pb-6"
        {...LAYOUT_PAGE}
      >
        <PageHeader title="Chats">
          {mayStart && (
            <Button size="sm" variant="outline" onClick={() => setSearch({ new: "dm" })}>
              <MessageSquareIcon aria-hidden />
              Start DM
            </Button>
          )}
          {mayCreate && (
            <Button size="sm" variant="outline" onClick={() => setSearch({ new: "channel" })}>
              <PlusIcon aria-hidden />
              Create channel
            </Button>
          )}
        </PageHeader>
        {/* One line from 900px; a narrower window puts the search under the tabs. */}
        <div data-chats-toolbar className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            aria-label="Chat lists"
            className="max-sm:w-full max-[384px]:grid max-[384px]:grid-cols-2"
            value={[tab]}
            onValueChange={(values) => {
              const next = tabs.find((t) => t === values[0]);
              if (next) showTab(next);
            }}
          >
            {tabs.map((t) => (
              <Toggle key={t} value={t} className="max-sm:h-8 max-sm:flex-auto">
                {TAB_LABEL[t]}
                {badges[t] > 0 && (
                  <CountPill
                    mention
                    text={String(badges[t])}
                    label={`${badges[t]} unread on ${TAB_LABEL[t]}`}
                  />
                )}
              </Toggle>
            ))}
          </ToggleGroup>
          <div className="flex min-w-48 flex-1 justify-end">
            <FilterBox
              value={query}
              onChange={(q) => setSearch({ q }, { replace: true })}
              className="max-sm:max-w-none"
              label="Find a chat by name"
              placeholder="Find a chat by name"
            />
          </div>
        </div>
        {failed ? (
          <div role="alert" className="flex shrink-0 items-center gap-2">
            <QuietLine fact="Couldn't load chats." className="flex-1" />
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                list.retry();
                directory.retry();
              }}
            >
              Retry
            </Button>
          </div>
        ) : offline ? (
          <div role="status" className="shrink-0">
            <QuietLine fact="Offline." hint="Chats may be out of date." />
          </div>
        ) : null}
        {!loaded && !failed && (
          <div role="status">
            <QuietLine fact="Loading…" />
          </div>
        )}
        {(suggested.length > 0 || rows.length > 0) && (
          <div data-chats-scroll className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            {suggested.length > 0 && (
              <section
                aria-label="Suggested to pin"
                className="shrink-0 border bg-card"
                {...RADIUS_PANEL}
              >
                <h2 className="border-b px-4 py-2.5" {...TEXT_SECTION}>
                  Suggested to pin
                </h2>
                <ul className="p-1">
                  {suggested.map((chat) => (
                    <li
                      key={chat.id}
                      data-chat-suggestion={chat.id}
                      className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-1.5"
                    >
                      <span className="text-muted-foreground">
                        <ChatIcon chat={chat} />
                      </span>
                      {chat.me.can.read ? (
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          onClick={() => open(chat.id)}
                        >
                          <SuggestionText chat={chat} />
                        </button>
                      ) : (
                        <span className="flex min-w-0 flex-1 flex-col">
                          <SuggestionText chat={chat} />
                        </span>
                      )}
                      {chat.me.request ? (
                        <span className="text-muted-foreground text-xs">Requested</span>
                      ) : (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={actions.isBusy(chat.id)}
                          onClick={() => {
                            if (chat.me.member) void actions.togglePin(chat);
                            // If only the pin fails the person has joined, and it stays suggested.
                            else if (chat.me.can.join)
                              void actions.run(
                                chat.id,
                                { kind: "join", id: chat.id },
                                { kind: "pin", id: chat.id },
                              );
                            else void actions.run(chat.id, { kind: "request", id: chat.id });
                          }}
                        >
                          {chat.me.member || chat.me.can.join ? <PinIcon aria-hidden /> : null}
                          {chat.me.member
                            ? "Pin"
                            : chat.me.can.join
                              ? "Join and pin"
                              : "Ask to join"}
                          <span className="sr-only"> #{chat.name}</span>
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {rows.length > 0 && (
              <ul
                aria-label={TAB_LABEL[tab] + " chats"}
                className="shrink-0 border bg-card p-1"
                {...RADIUS_PANEL}
              >
                {rows.map((chat) => (
                  <ChatListRow
                    key={chat.id}
                    chat={chat}
                    flags={flags}
                    login={login}
                    me={me}
                    actions={actions}
                    onOpen={() => open(chat.id)}
                    onLeaveConfirm={setLeaving}
                    onArchive={setArchiving}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
        {loaded && rows.length === 0 && suggested.length === 0 && (
          <Empty
            tab={tab}
            query={query}
            elsewhere={elsewhere && { tab: elsewhere, count: onTab(elsewhere).length }}
            show={showTab}
            browse={tabs.includes("browse")}
            start={mayStart}
          />
        )}
      </div>
      {dialog === "channel" && (
        <CreateChannelDialog enterprise={enterprise} onClose={closeDialog} onOpened={openCreated} />
      )}
      {dialog === "dm" && (
        <StartDmDialog
          enterprise={enterprise}
          chats={list.value}
          onClose={closeDialog}
          onOpened={openCreated}
        />
      )}
      <LeaveConfirm
        chat={leaving}
        busy={leaving !== undefined && actions.isBusy(leaving.id)}
        onCancel={() => setLeaving(undefined)}
        onLeave={() => {
          if (leaving) void actions.leave(leaving).then(() => setLeaving(undefined));
        }}
      />
      <AlertDialog
        open={archiving !== undefined}
        onOpenChange={(next) => {
          if (!next) setArchiving(undefined);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive #{archiving?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Nobody can post or join until it is unarchived. Nothing is deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={archiving !== undefined && actions.isBusy(archiving.id)}
              onClick={() => {
                if (archiving)
                  void actions
                    .run(archiving.id, {
                      kind: "settings",
                      id: archiving.id,
                      patch: { archived: true },
                    })
                    .then(() => setArchiving(undefined));
              }}
            >
              Confirm archive
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}

function SuggestionText({ chat }: { chat: Channel }) {
  return (
    <>
      <span className="max-w-full truncate text-sm">{chat.name}</span>
      <span className="max-w-full truncate text-muted-foreground text-xs">
        {chat.defaultChannel ? "Default channel" : chat.purpose || "Channel"}
        {chat.me.member ? " · you're a member" : " · not joined yet"}
      </span>
    </>
  );
}

/** One sentence, and at most one way on. */
function Empty(props: {
  tab: ChatTab;
  query: string;
  elsewhere: { tab: ChatTab; count: number } | undefined;
  show: (tab: ChatTab) => void;
  browse: boolean;
  start: boolean;
}) {
  const { tab, query, elsewhere } = props;
  if (query)
    return (
      <div className="flex shrink-0 items-center gap-2">
        <QuietLine
          className="flex-1"
          fact={`No ${SEARCHED[tab]} matches “${query}”.`}
          hint={
            elsewhere &&
            `${elsewhere.count === 1 ? "1 match" : elsewhere.count + " matches"} in ${TAB_LABEL[elsewhere.tab]}.`
          }
        />
        {elsewhere && (
          <Button size="sm" variant="outline" onClick={() => props.show(elsewhere.tab)}>
            Show in {TAB_LABEL[elsewhere.tab]}
          </Button>
        )}
      </div>
    );
  const [fact, hint] = {
    joined: [
      "Channels you join show here.",
      props.browse ? "Find one on the Browse tab." : undefined,
    ],
    browse: ["You're in every channel you can see.", undefined],
    dms: [
      "No direct messages yet.",
      props.start ? "Use Start DM to message a person or an agent." : undefined,
    ],
    archived: ["Archived chats show here.", undefined],
  }[tab] as [string, string | undefined];
  return <QuietLine fact={fact} hint={hint} className="shrink-0" />;
}

// Banneret Hub: company chat inside the Orchestrator surface: a list of the person's channels and direct
// messages, one conversation to read and reply to, and the same body as its own surface entry. It reuses the
// Chats screen's timeline, composer and rules; what a person may see or post is whatever the relay already
// says. It exists only for the company workspace the orchestrator works in, and only where the relay offers chat.
import type { ChatConversation, ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { chatHref } from "../chat/chatLinks";
import { ChatIcon, CountPill } from "../chat/chatParts";
import { chatTab, rowBadge, sortChats } from "../chat/chats.logic";
import { Timeline } from "../chat/ChannelPage";
import {
  channelMembers,
  conversations,
  conversationTitle,
  handles,
  offersConversation,
  useChatRead,
} from "../chat/client";
import { chatsChanged, useChatEditRevision } from "../chat/useChats";
import { relayKey } from "../enrolmentStore";
import { QuietLine } from "../ui/QuietLine";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { useOrchestratorRole, type OrchestratorRole } from "./role";

export interface ChatTarget {
  readonly id: string;
  /** A thread inside the conversation. */
  readonly root?: string | undefined;
}

/** The company feed when this orchestrator's company offers chat; null for Personal and elsewhere. */
export function useCompanyChat(role: OrchestratorRole | null): EnterpriseFeed | null {
  const enterprise = useEnterpriseFeed();
  if (role === null || role.relayOrigin === "" || enterprise === null) return null;
  if (
    enterprise.target.relayOrigin !== role.relayOrigin ||
    enterprise.environmentId !== role.environmentId
  )
    return null;
  const { feed } = enterprise;
  return feed.sectionsKnown && feed.sections.includes("chat") ? enterprise : null;
}

/** The person's own channels and direct messages the relay offers them, newest news first. */
export function useCompanyChats(enterprise: EnterpriseFeed | null) {
  const edits = useChatEditRevision();
  const read = useChatRead(
    () => (enterprise ? conversations(enterprise.target) : Promise.resolve([])),
    [enterprise ? relayKey(enterprise.target) : "", enterprise?.feed.chatRevision ?? 0, edits].join(
      ":",
    ),
  );
  const flags = enterprise?.feed.chatFlags ?? [];
  const login = enterprise?.enrolment.me?.login;
  const offered = (read.value ?? []).filter((chat) => offersConversation(chat, flags));
  const chats = [
    ...sortChats(
      offered.filter((chat) => chatTab(chat) === "joined"),
      "joined",
      login,
    ),
    ...sortChats(
      offered.filter((chat) => chatTab(chat) === "dms"),
      "dms",
      login,
    ),
  ];
  const waiting = chats.reduce(
    (sum, chat) => sum + (chat.kind === "dm" ? chat.me.unread : chat.me.mentions),
    0,
  );
  return { chats, waiting, error: read.error, login };
}

const SHOWN = 8;

export function CompanyChatList(props: {
  readonly chats: ReadonlyArray<ChatConversation>;
  readonly login: string | undefined;
  readonly open: (target: ChatTarget) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? props.chats : props.chats.slice(0, SHOWN);
  return (
    <div data-testid="company-chat-list">
      {shown.map((chat) => {
        const badge = rowBadge(chat);
        return (
          <button
            key={chat.id}
            type="button"
            data-testid="chat-row"
            onClick={() => props.open({ id: chat.id })}
            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <ChatIcon chat={chat} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium text-sm">
                {conversationTitle(chat, props.login)}
              </span>
              <span className="truncate text-muted-foreground text-xs">
                {chat.kind === "dm" ? "Direct message" : chat.purpose || "Channel"}
              </span>
            </span>
            {badge ? (
              <CountPill text={badge.text} label={badge.label} mention={badge.mention} />
            ) : null}
          </button>
        );
      })}
      {props.chats.length > SHOWN ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="px-2 py-1 font-medium text-primary text-xs"
        >
          {all ? "Show fewer" : `All ${props.chats.length} conversations`}
        </button>
      ) : null}
    </div>
  );
}

/** One conversation: the Chats screen's timeline and composer, under a bar with a way back. */
export function CompanyChatView(props: {
  readonly enterprise: EnterpriseFeed;
  readonly target: ChatTarget;
  readonly back: () => void;
}) {
  const { enterprise, target } = props;
  const router = useRouter();
  const [gone, setGone] = useState(false);
  const flags = enterprise.feed.chatFlags ?? [];
  const revision = enterprise.feed.chatRevision ?? 0;
  const edits = useChatEditRevision();
  const rows = useChatRead(() => conversations(enterprise.target), `${revision}:${edits}`);
  const agents = useChatRead(
    () => (flags.includes("agents") ? handles(enterprise.target) : Promise.resolve([])),
    revision,
  );
  const channel = gone
    ? undefined
    : rows.value?.find((chat) => chat.id === target.id && offersConversation(chat, flags));
  const roster = useChatRead(
    () => (channel ? channelMembers(enterprise.target, target.id) : Promise.resolve([])),
    `${revision}:${channel?.id ?? ""}`,
  );
  const me = enterprise.enrolment.me;
  const people = [
    ...(roster.value?.filter((member) => member.kind === "person") ?? []),
    ...(flags.includes("agents") ? (agents.value ?? []) : []).filter(
      (handle) =>
        (me?.permissions.includes("agents.mention") && flags.includes("others_agents")) ||
        handle.owner === me?.login,
    ),
  ];
  const title = channel ? conversationTitle(channel, me?.login) : "";
  // Threads and settings live on the Chats screen; the surface shows the conversation itself.
  const openOnPage = (root?: string) => void router.navigate({ href: chatHref(target.id, root) });
  return (
    <div data-testid="company-chat-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Back to the list"
          onClick={props.back}
        >
          <ArrowLeftIcon />
        </Button>
        <span className="min-w-0 flex-1 truncate font-semibold text-sm">
          {title || "Conversation"}
        </span>
        <Button size="compact" variant="ghost-muted" onClick={() => openOnPage(target.root)}>
          <ExternalLinkIcon />
          Open in Chats
        </Button>
      </div>
      {channel ? (
        <section data-chat-column className="min-h-0 flex-1">
          <Timeline
            key={channel.id}
            enterprise={enterprise}
            channel={channel}
            root={undefined}
            focus={undefined}
            people={people}
            query=""
            open={openOnPage}
            tabId={undefined}
            membershipChanged={chatsChanged}
            missing={() => setGone(true)}
          />
        </section>
      ) : (
        <QuietLine
          fact={
            rows.value || gone
              ? "This conversation is no longer available to you."
              : rows.error
                ? "Could not load this conversation."
                : "Loading conversation."
          }
        />
      )}
    </div>
  );
}

/** Company chat as a surface of its own: the list, then one conversation. */
export function CompanyChatSurface(props: { readonly threadRef: ScopedThreadRef }) {
  const role = useOrchestratorRole(props.threadRef);
  const enterprise = useCompanyChat(role);
  const { chats, login, error } = useCompanyChats(enterprise);
  const [target, setTarget] = useState<ChatTarget | null>(null);
  if (enterprise === null)
    return (
      <p
        data-testid="company-chat-none"
        className="px-6 py-14 text-center text-muted-foreground text-sm"
      >
        Company chat is not available here.
      </p>
    );
  if (target)
    return <CompanyChatView enterprise={enterprise} target={target} back={() => setTarget(null)} />;
  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto p-1.5")}>
      {chats.length === 0 ? (
        <QuietLine fact={error ? "Could not load your conversations." : "No conversations yet."} />
      ) : (
        <CompanyChatList chats={chats} login={login} open={setTarget} />
      )}
    </div>
  );
}

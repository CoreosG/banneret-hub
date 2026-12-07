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
import { RecipeDraftReview } from "../chat/RecipeDraftReview";
import { chatHref, recipeDraftHref } from "../chat/chatLinks";
import { ChatIcon, CountPill } from "../chat/chatParts";
import { chatTab, rowBadge, sortChats } from "../chat/chats.logic";
import { Timeline } from "../chat/ChannelPage";
import {
  channelMembers,
  conversations,
  conversationTitle,
  handles,
  history,
  offersConversation,
  useChatRead,
} from "../chat/client";
import { chatsChanged, useChatEditRevision } from "../chat/useChats";
import { useQuietThreadShell } from "../../state/entities";
import { relayKey } from "../enrolmentStore";
import { QuietLine } from "../ui/QuietLine";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { waitingCount } from "./companyChatModel";
import { threadPlace } from "./inWorkspace";
import { useOrchestratorRole, type OrchestratorRole } from "./role";

export interface ChatTarget {
  readonly id: string;
  readonly draftId?: string | undefined;
  /** A thread inside the conversation. */
  readonly root?: string | undefined;
  /** In a thread, the read position of the message a Needs you item points at. */
  readonly seq?: number | undefined;
}

/**
 * The company feed when company chat belongs in this thread: the thread is in that company's workspace now (the
 * server's own record, not the saved designation, which a move leaves behind), and its relay offers chat. Null in
 * Personal, in another workspace and elsewhere.
 */
export function useCompanyChat(
  role: OrchestratorRole | null,
  thread: ScopedThreadRef | null,
): EnterpriseFeed | null {
  const enterprise = useEnterpriseFeed();
  // Follows the thread's own record, so a move shows at once.
  useQuietThreadShell(thread);
  if (role === null || role.relayOrigin === "" || enterprise === null || thread === null)
    return null;
  if (
    enterprise.target.relayOrigin !== role.relayOrigin ||
    enterprise.environmentId !== role.environmentId
  )
    return null;
  if (threadPlace(thread.environmentId, thread.threadId, enterprise.workspace.id) !== "here")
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
  return { chats, waiting: waitingCount(chats), error: read.error, login };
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

/**
 * One conversation: the Chats screen's timeline and composer, under a bar with a way back. A target with a
 * thread opens that thread: replies go to it, and the message the target points at is outlined.
 */
export function CompanyChatView(props: {
  readonly enterprise: EnterpriseFeed;
  readonly target: ChatTarget;
  /** Shows another conversation or thread, or the list for `null`. */
  readonly show: (target: ChatTarget | null) => void;
  readonly draftChanged?: (() => void) | undefined;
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
  // A threaded item names a read position, not a message: the thread says which message that is.
  const seeks = target.root !== undefined && target.seq !== undefined;
  const anchor = useChatRead(
    () =>
      seeks
        ? history(enterprise.target, target.id, target.root, 1).then(({ items }) => ({
            id: items.find((message) => message.seq === target.seq)?.id,
          }))
        : Promise.resolve({ id: undefined }),
    `${revision}:${target.id}:${target.root ?? ""}:${target.seq ?? ""}`,
  );
  const anchored = !seeks || anchor.value !== undefined || anchor.error !== undefined;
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
  const openOnPage = () =>
    void router.navigate({
      href: target.draftId
        ? recipeDraftHref(target.id, target.draftId)
        : chatHref(target.id, target.root),
    });
  return (
    <div data-testid="company-chat-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={
            target.draftId
              ? "Back to Work"
              : target.root
                ? "Back to the channel"
                : "Back to the list"
          }
          onClick={() => props.show(target.root ? { id: target.id } : null)}
        >
          <ArrowLeftIcon />
        </Button>
        <span className="min-w-0 flex-1 truncate font-semibold text-sm">
          {target.root ? "Thread" : ""}
          {target.root && title ? " · " : ""}
          {title || (target.root ? "" : "Conversation")}
          {target.draftId && " · Agents lane"}
        </span>
        <Button size="compact" variant="ghost-muted" onClick={openOnPage}>
          <ExternalLinkIcon />
          Open in Chats
        </Button>
      </div>
      {channel && anchored ? (
        <section data-chat-column className="min-h-0 flex-1">
          {target.draftId && channel.me.member && (
            <RecipeDraftReview
              key={target.draftId}
              target={enterprise.target}
              conversationId={target.id}
              deliveryId={target.draftId}
              changed={props.draftChanged}
            />
          )}
          <Timeline
            // Everything the timeline holds, a draft included, belongs to one relay, person and place.
            key={[
              relayKey(enterprise.target),
              me?.login ?? "",
              channel.id,
              target.root ?? "",
              anchor.value?.id ?? "",
              target.draftId ?? "",
            ].join("/")}
            enterprise={enterprise}
            channel={channel}
            root={target.root}
            focus={anchor.value?.id}
            lane={target.draftId ? "agents" : undefined}
            people={people}
            query=""
            open={(root) => props.show({ id: target.id, root })}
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
  const enterprise = useCompanyChat(role, props.threadRef);
  if (enterprise === null)
    return (
      <p
        data-testid="company-chat-none"
        className="px-6 py-14 text-center text-muted-foreground text-sm"
      >
        Company chat is not available here.
      </p>
    );
  // Keyed by relay and person: another company's list, selection, messages and draft never carry over.
  return (
    <CompanyChatBrowser
      key={`${relayKey(enterprise.target)}/${enterprise.enrolment.me?.login ?? ""}`}
      enterprise={enterprise}
    />
  );
}

function CompanyChatBrowser(props: { readonly enterprise: EnterpriseFeed }) {
  const { enterprise } = props;
  const { chats, login, error } = useCompanyChats(enterprise);
  const [target, setTarget] = useState<ChatTarget | null>(null);
  if (target) return <CompanyChatView enterprise={enterprise} target={target} show={setTarget} />;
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

import { DeletedMessage } from "./DeletedMessage";
import { countLabel } from "../countLabel";
import { matchesReview } from "./reviewPr";
import { AskCard } from "./AgentAskCards";
import { HandoffCards } from "./HandoffCards";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../../components/ui/sheet";
import { ChannelMembers } from "./ChannelMembers";
import { RequestControl } from "./JoinRequests";
import { randomUUID } from "../../lib/utils";
import "./chat.css";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { LegendList } from "@legendapp/list/react";
import type { ChatConversation, ChatMember, ChatMessage, ChannelAction } from "@t3tools/contracts";
import { allBoardCards } from "@t3tools/contracts";
import { useOpenTask } from "../useOpenTask";
import { LeaseChip } from "../ui/Chips";
import { BellOffIcon, HashIcon, LockIcon, SendIcon, XIcon, UsersIcon } from "lucide-react";
import { Button, InlineButton } from "../../components/ui/button";
import { chatsHref, recipeOriginalAskHref } from "./chatLinks";
import { leaveRule } from "./chats.logic";
import { LeaveConfirm } from "./chatParts";
import { chatsChanged, useChatActions, useChatEditRevision } from "./useChats";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { relayKey } from "../enrolmentStore";
import { FilterBox } from "../ui/FilterBox";
import { QuietLine } from "../ui/QuietLine";
import { RelativeTime } from "../ui/RelativeTime";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { useTabsStore, keep } from "../tabs/tabsStore";
import {
  handles,
  conversations,
  conversationTitle,
  offersConversation,
  channelMembers,
  history,
  replyAuthors,
  chatErrorMessage,
  isDefinitiveChatRefusal,
  chatRpc,
  useChatRead,
} from "./client";
import { ChannelSettings } from "./ChannelSettings";
import { chatHref } from "./ChannelRows";
import { PostToTracker } from "./PostToTracker";
import { OwnedElsewhere } from "../OwnedElsewhere";
import { Markdown } from "./Markdown";
import { SystemLine } from "./SystemLine";
import { LaneColumn, LaneSwitch, LaneTab, LaneViewControl, useLaneLayout } from "./LaneColumn";
import { laneOffered, laneViewOf, subscribedAgents } from "./lane";
import { RecipeSetupReview } from "./RecipeSetupReview";
import { RecipeDraftReview } from "./RecipeDraftReview";
import { RecipeRunLink } from "./RecipeRunLink";
import { recipes as readRecipes, recipesOffered } from "./recipes";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { systemSentence } from "./systemSentence";

type Person = Pick<Extract<ChatMember, { kind: "person" }>, "id" | "login">;
const combinedDestinationKey = "banneret:combined-chat-destination";
const day = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric" });
const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const author = (m: ChatMessage) =>
  m.author.kind === "person"
    ? m.author.login
    : m.author.kind === "agent"
      ? m.author.handle
      : "System";
type View = {
  enterprise: EnterpriseFeed;
  id: string;
  root: string | undefined;
  focus?: string | undefined;
  recipeSetup?: string | undefined;
  recipeDraft?: string | undefined;
};
export function ChannelPage({
  id,
  root,
  focus,
  recipeSetup,
  recipeDraft,
}: Omit<View, "enterprise">) {
  const enterprise = useEnterpriseFeed();
  if (!enterprise?.feed.sectionsKnown || !enterprise.feed.sections.includes("chat"))
    return enterprise?.feed.elsewhere?.chat ? (
      <OwnedElsewhere capabilities={["chat"]} />
    ) : (
      <QuietLine fact="This page is unavailable." />
    );
  return (
    <ChannelView
      key={[relayKey(enterprise.target), id, focus, recipeDraft].join("/")}
      enterprise={enterprise}
      id={id}
      root={enterprise.feed.chatFlags?.includes("threads") ? root : undefined}
      focus={focus}
      recipeSetup={recipeSetup}
      recipeDraft={recipeDraft}
    />
  );
}
export function DmPrivacy({
  channel,
  title,
  login,
  showAgentReaders,
}: {
  channel: Extract<ChatConversation, { kind: "dm" }>;
  title: string;
  login: string | undefined;
  showAgentReaders: boolean;
}) {
  return (
    <>
      <p>
        {channel.members.length === 2
          ? "Private to you and " + title + "."
          : "Private to the " + channel.members.length + " participants."}{" "}
        The relay's operator can read it.
      </p>
      {channel.members
        .filter((m) => m.kind === "agent")
        .map((h) => (
          <p key={h.id}>
            {h.ownerLogin === login
              ? "Messages go to your agent’s thread."
              : "Questions only. This agent takes instructions from " + h.ownerLogin + "."}
          </p>
        ))}
      {showAgentReaders &&
        channel.agentReaders.map((p) => (
          <p key={p.personId}>{p.login}'s agents can read this conversation.</p>
        ))}
    </>
  );
}
function ChannelView({ enterprise, id, root, focus, recipeSetup, recipeDraft }: View) {
  const { environmentId, relayOrigin } = enterprise.target;
  const load = () => conversations({ environmentId, relayOrigin });
  const flags = enterprise.feed.chatFlags ?? [];
  const revision = enterprise.feed.chatRevision ?? 0;
  const [membershipRevision, updateMembership] = useState(0);
  const membershipChanged = () => updateMembership((n) => n + 1);
  const edits = useChatEditRevision();
  const rows = useChatRead(load, revision + ":" + membershipRevision + ":" + edits);
  const agents = useChatRead(
    () =>
      enterprise.feed.chatFlags?.includes("agents")
        ? handles(enterprise.target)
        : Promise.resolve([]),
    revision,
  );
  const [missingAt, setMissingAt] = useState<number | null>(null);
  const missing = () => setMissingAt(revision);
  const channel =
    missingAt === revision
      ? undefined
      : rows.value?.find((c) => c.id === id && offersConversation(c, flags));
  const roster = useChatRead(
    () => (channel ? channelMembers({ environmentId, relayOrigin }, id) : Promise.resolve([])),
    revision + ":" + membershipRevision + ":" + (channel?.id ?? ""),
  );
  const people = roster.value?.filter((m) => m.kind === "person");
  const title = channel ? conversationTitle(channel, enterprise.enrolment.me?.login) : "";
  const router = useRouter();
  const [q, setQ] = useState("");
  const [settings, setSettings] = useState(false);
  const [showMembers, setMembers] = useState(false);
  const [error, setError] = useState("");
  const href = chatHref(id, root, focus);
  const tabId = useTabsStore(
    (s) => s.tabs.find((t) => t.href === href && t.workspaceId === enterprise.workspace.id)?.id,
  );
  const open = (thread?: string) => void router.navigate({ href: chatHref(id, thread) });
  const actions = useChatActions(enterprise.target);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const me = enterprise.enrolment.me;
  const leave = channel && me ? leaveRule(channel, me) : "hidden";
  const laneOn = laneOffered(flags);
  // Wide enough for the lane beside the channel; below that it is one column with a People | Agents switch.
  const wide = useMediaQuery({ min: 1180 });
  const lane = useLaneLayout();
  const [narrowLane, setNarrowLane] = useState<"people" | "agents" | null>(
    recipeSetup ? "agents" : null,
  );
  const view = channel ? laneViewOf(channel) : "separate";
  const subscribed = subscribedAgents(roster.value ?? []);
  // The person's recipes live on this machine; the relay only knows their handles.
  const recipesOn = recipesOffered(flags);
  const recipeList = useChatRead(
    () => (recipesOn ? readRecipes(enterprise.target) : Promise.resolve([])),
    revision + ":" + membershipRevision + ":" + recipesOn,
  );
  // Only this machine's agents can be subscribed from here: the brief and the wake both live on it.
  const mineToSubscribe = (agents.value ?? []).filter(
    (h) =>
      h.owner === me?.login &&
      h.machineId === enterprise.enrolment.machineId &&
      !subscribed.some((s) => s.id === h.id),
  );
  async function changeView(next: "separate" | "combined") {
    try {
      await chatRpc.run(enterprise.target, { kind: "laneView", id, view: next });
      chatsChanged();
      setError("");
    } catch (e) {
      setError(chatErrorMessage(e));
    }
  }
  async function leaveChannel(left: ChatConversation) {
    const done = await actions.leave(left);
    setConfirmLeave(false);
    if (!done) return;
    membershipChanged();
    setMembers(false);
  }
  const mentionable = [
    ...(people ?? []),
    ...(flags.includes("agents") ? (agents.value ?? []) : []).filter(
      (h) =>
        (enterprise.enrolment.me?.permissions.includes("agents.mention") &&
          enterprise.feed.chatFlags?.includes("others_agents")) ||
        h.owner === enterprise.enrolment.me?.login,
    ),
  ];
  const selectedLane = narrowLane ?? (recipeDraft ? "agents" : "people");
  const draftReview = recipesOn && channel?.me.member && recipeDraft && (
    <RecipeDraftReview
      key={recipeDraft}
      target={enterprise.target}
      conversationId={id}
      deliveryId={recipeDraft}
    />
  );
  const laneTimeline = channel && (
    <>
      {draftReview}
      <Timeline
        key="agents-lane"
        enterprise={enterprise}
        channel={channel}
        root={undefined}
        lane="agents"
        people={mentionable}
        query=""
        open={open}
        tabId={tabId}
        membershipChanged={membershipChanged}
        missing={missing}
      />
    </>
  );
  return (
    <SidebarInset data-chat-shell role="main">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="truncate text-muted-foreground">{enterprise.workspace.name}</span>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <InlineButton tone="muted" onClick={() => void router.navigate({ href: chatsHref() })}>
            Chats
          </InlineButton>
          {channel && (
            <>
              <span aria-hidden className="text-muted-foreground">
                /
              </span>
              <span className="truncate font-medium">{title}</span>
            </>
          )}
        </span>
      </WorkspacePageHeader>
      {rows.error && <p role="alert">{rows.error}</p>}
      {channel ? (
        <div data-chat-columns>
          <section data-chat-column>
            <header data-chat-heading>
              <div>
                <h1>
                  {channel.kind === "dm" ? <LockIcon size={20} /> : <HashIcon size={20} />}
                  {channel.kind === "channel" ? channel.name : title}
                </h1>
                {channel.kind === "dm" ? (
                  <DmPrivacy
                    channel={channel}
                    title={title}
                    showAgentReaders={
                      flags.includes("agents") && flags.includes("agent_owner_dm_read")
                    }
                    login={enterprise.enrolment.me?.login}
                  />
                ) : (
                  <p>
                    {channel.purpose}{" "}
                    {flags.includes("agents") &&
                      channel.agents !== "off" &&
                      "Only an explicit @mention reaches another agent."}
                  </p>
                )}
              </div>
              {channel.kind === "channel" && flags.includes("channel_access") && (
                <button onClick={() => setSettings(true)}>Channel settings</button>
              )}
              {settings && channel.kind === "channel" && (
                <ChannelSettings
                  key={JSON.stringify([
                    channel.access,
                    channel.managers,
                    channel.agents,
                    channel.archived,
                  ])}
                  enterprise={enterprise}
                  channel={channel}
                  people={people}
                  close={() => setSettings(false)}
                  saved={membershipChanged}
                />
              )}
              <button onClick={() => setMembers(!showMembers)}>
                <UsersIcon size={15} />
                {countLabel(channel.memberCount.people, "person", "people")}
                {flags.includes("agents") &&
                  ` · ${countLabel(channel.memberCount.agents, "agent")}`}
              </button>
              {channel.kind === "channel" && channel.me.member && (
                // The muted state sits beside the level it silences.
                <div className="flex items-center gap-2">
                  <label data-chat-notifications>
                    Notifications{" "}
                    <select
                      aria-label="Channel notifications"
                      value={channel.me.notify}
                      onChange={async (e) => {
                        const level = e.target.value;
                        if (level !== "all" && level !== "mentions" && level !== "nothing") return;
                        try {
                          await chatRpc.run(enterprise.target, {
                            kind: "notifications",
                            id,
                            // The level and Mute are separate: changing one keeps the other.
                            settings: { notify: level, muted: channel.me.muted },
                          });
                          chatsChanged();
                          setError("");
                        } catch (e) {
                          setError(chatErrorMessage(e));
                        }
                      }}
                    >
                      <option value="all">All</option>
                      <option value="mentions">Mentions</option>
                      <option value="nothing">Nothing</option>
                    </select>
                  </label>
                  {channel.me.muted && (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label="Unmute this channel: its alerts are off"
                      disabled={actions.isBusy(channel.id)}
                      onClick={() => void actions.toggleMute(channel)}
                    >
                      <BellOffIcon aria-hidden />
                      Unmute
                    </Button>
                  )}
                </div>
              )}
              {laneOn && channel.me.member && (
                <LaneViewControl
                  view={view}
                  busy={actions.isBusy(channel.id)}
                  change={(next) => void changeView(next)}
                />
              )}
              {flags.includes("search") && (
                <FilterBox
                  value={q}
                  onChange={setQ}
                  label="Search conversation"
                  placeholder={"Search " + title}
                />
              )}
            </header>
            {showMembers && (
              <Sheet
                open
                onOpenChange={(open) => {
                  if (!open) setMembers(false);
                }}
              >
                <SheetContent>
                  <SheetHeader>
                    <SheetTitle>
                      {channel.kind === "channel" ? "Members of #" + channel.name : "Members"}
                    </SheetTitle>
                    <p className="text-xs text-muted-foreground">
                      {countLabel(channel.memberCount.people, "person", "people")} ·{" "}
                      {countLabel(channel.memberCount.agents, "agent")}
                    </p>
                  </SheetHeader>
                  <section data-chat-members className="overflow-auto">
                    {roster.value && (
                      <ChannelMembers
                        enterprise={enterprise}
                        channel={channel}
                        members={roster.value}
                        agents={agents.value ?? []}
                        changed={membershipChanged}
                      />
                    )}{" "}
                    {roster.error}
                    {channel.kind === "channel" && leave !== "hidden" && (
                      <button
                        disabled={actions.isBusy(channel.id)}
                        onClick={() => {
                          if (leave === "confirm") setConfirmLeave(true);
                          else void leaveChannel(channel);
                        }}
                      >
                        Leave channel
                      </button>
                    )}
                  </section>
                </SheetContent>
              </Sheet>
            )}
            {error && <p role="alert">{error}</p>}
            <LeaveConfirm
              chat={confirmLeave && channel.kind === "channel" ? channel : undefined}
              busy={actions.isBusy(channel.id)}
              onCancel={() => setConfirmLeave(false)}
              onLeave={() => void leaveChannel(channel)}
            />
            {recipeSetup && recipesOn && channel.me.member && (
              <RecipeSetupReview
                key={recipeSetup}
                threadId={recipeSetup}
                target={enterprise.target}
                workspaceId={enterprise.workspace.id}
                conversationId={id}
                conversationName={channel.kind === "channel" ? channel.name : title}
                close={() => open()}
                saved={membershipChanged}
              />
            )}
            {view === "combined" && draftReview}
            {laneOn && view === "separate" && !wide && (
              <LaneSwitch
                lane={selectedLane}
                change={setNarrowLane}
                peopleUnread={channel.me.unread}
              />
            )}
            {laneOn && view === "separate" && !wide && selectedLane === "agents" ? (
              <LaneColumn
                target={enterprise.target}
                channel={channel}
                members={subscribed}
                me={me?.login}
                mine={mineToSubscribe}
                recipes={recipeList.value ?? []}
                recipesOn={recipesOn && recipeList.value !== undefined && !recipeList.error}
                workspaceId={enterprise.workspace.id}
                changed={membershipChanged}
                docked={false}
                width={lane.layout.width}
                collapse={() => {
                  if (recipeDraft) open();
                  lane.setCollapsed(true);
                }}
                resize={{ preview: lane.previewWidth, keep: lane.keepWidth }}
              >
                {laneTimeline}
              </LaneColumn>
            ) : (
              <Timeline
                key={laneOn && view === "combined" ? "all" : "people"}
                enterprise={enterprise}
                channel={channel}
                root={undefined}
                focus={root ? undefined : focus}
                lane={laneOn && view === "combined" ? "all" : undefined}
                people={mentionable}
                query={flags.includes("search") ? q : ""}
                open={open}
                tabId={tabId}
                membershipChanged={membershipChanged}
                missing={missing}
              />
            )}
          </section>
          {laneOn &&
            view === "separate" &&
            wide &&
            (lane.layout.collapsed && !recipeDraft ? (
              <LaneTab open={() => lane.setCollapsed(false)} />
            ) : (
              <LaneColumn
                target={enterprise.target}
                channel={channel}
                members={subscribed}
                me={me?.login}
                mine={mineToSubscribe}
                recipes={recipeList.value ?? []}
                recipesOn={recipesOn && recipeList.value !== undefined && !recipeList.error}
                workspaceId={enterprise.workspace.id}
                changed={membershipChanged}
                docked
                width={lane.layout.width}
                collapse={() => {
                  if (recipeDraft) open();
                  lane.setCollapsed(true);
                }}
                resize={{ preview: lane.previewWidth, keep: lane.keepWidth }}
              >
                {laneTimeline}
              </LaneColumn>
            ))}
          {root && (
            <aside data-chat-thread>
              <header data-chat-heading>
                <h2>Thread</h2>
                <ThreadFollow key={root} root={root} enterprise={enterprise} />
                <button aria-label="Close thread" onClick={() => open()}>
                  <XIcon size={18} />
                </button>
              </header>
              <Timeline
                key={root}
                enterprise={enterprise}
                channel={channel}
                root={root}
                focus={focus}
                people={mentionable}
                query=""
                open={open}
                tabId={tabId}
                membershipChanged={membershipChanged}
                missing={missing}
              />
            </aside>
          )}
        </div>
      ) : (
        <QuietLine
          fact={
            rows.value || rows.missing
              ? "This channel is no longer available to you."
              : "Loading channel."
          }
        />
      )}
    </SidebarInset>
  );
}
function composerRestriction(channel: ChatConversation) {
  const reason =
    channel.kind === "channel" &&
    channel.access.post === "roles" &&
    channel.access.postRoles?.join(",") === "founder"
      ? "Only people with the Founder role can post here."
      : channel.kind === "channel" && channel.access.post === "managers"
        ? "Only managers can post here."
        : "This conversation is read-only.";
  return reason + (channel.me.can.reply ? " You can reply in threads." : "");
}
function ReplyAvatars({
  enterprise,
  message,
}: {
  enterprise: EnterpriseFeed;
  message: ChatMessage;
}) {
  const preview = useChatRead(
    () => replyAuthors(enterprise.target, message.id),
    message.replyCount,
  );
  return (
    <span data-chat-repliers>
      {preview.value?.map((name) => (
        <span key={name} aria-label={name}>
          {name.slice(0, 2).toUpperCase()}
        </span>
      ))}
    </span>
  );
}
function ThreadFollow({ enterprise, root }: { enterprise: EnterpriseFeed; root: string }) {
  const [following, setFollowing] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <>
      <select
        aria-label="Thread notifications"
        disabled={pending}
        value={following === null ? "" : following ? "follow" : "unfollow"}
        onChange={async (e) => {
          const follow = e.target.value === "follow";
          setPending(true);
          try {
            await chatRpc.run(enterprise.target, {
              kind: follow ? "follow" : "unfollow",
              id: root,
            });
            setFollowing(follow);
            setError("");
          } catch (e) {
            setError(chatErrorMessage(e));
          }
          setPending(false);
        }}
      >
        <option value="" disabled>
          Thread notifications
        </option>
        <option value="follow">Follow</option>
        <option value="unfollow">Unfollow</option>
      </select>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function Timeline({
  enterprise,
  channel,
  root,
  people,
  query,
  open,
  tabId,
  membershipChanged,
  missing,
  focus,
  lane,
}: {
  enterprise: EnterpriseFeed;
  channel: ChatConversation;
  root: string | undefined;
  focus?: string | undefined;
  /** `agents` is the agents lane's own column; `all` is the Combined stream. Absent is the people lane. */
  lane?: "agents" | "all" | undefined;
  people: Person[];
  query: string;
  open: (root: string) => void;
  tabId: string | undefined;
  membershipChanged: () => void;
  missing: () => void;
}) {
  const { environmentId, relayOrigin } = enterprise.target;
  const flags = enterprise.feed.chatFlags ?? [];
  const [pages, setPages] = useState(1);
  const [localRevision, refresh] = useState(0);
  const [openingCursor] = useState(channel.me.readSeq);
  const [seekUnread] = useState(channel.me.unread > 0);
  const readHistory = (anchor: string | undefined) =>
    history(
      { environmentId, relayOrigin },
      channel.id,
      root,
      pages,
      seekUnread ? openingCursor : undefined,
      anchor,
      lane,
    );
  const load = () =>
    readHistory(focus).catch((e) => {
      // A linked message can be one this person may no longer see. The channel is still theirs.
      if (root || !focus || e.code !== "not_found") throw e;
      return readHistory(undefined);
    });
  const read = useChatRead(
    load,
    [enterprise.feed.chatRevision, localRevision, pages, lane ?? ""].join(":"),
    root ? undefined : missing,
  );
  const loaded = read.value?.items ?? [];
  /** A system line in plain words, when it carries the facts for them. */
  const sentence = (m: ChatMessage) =>
    m.kind === "system"
      ? systemSentence(
          m,
          loaded.find((a) => a.ask && a.ask.id === m.detail?.askId)?.ask?.kind,
          enterprise.feed.releaseReasons,
        )
      : undefined;
  const items = loaded.filter((m) => {
    if (!query) return true;
    const line = sentence(m);
    // A filter finds a system line by what it shows and by the relay's own words.
    return [m.text, line?.text, line?.reason]
      .join("\n")
      .toLowerCase()
      .includes(query.toLowerCase());
  });
  const openTask = useOpenTask(enterprise.target);
  const tasks = new Map(
    allBoardCards(enterprise.feed.board?.value).map((card) => [card.task.id, card]),
  );
  const unreadIndex =
    root || lane === "agents"
      ? -1
      : items.findIndex(
          // The agents lane is never unread, in the Combined stream too.
          (m) =>
            m.seq > openingCursor &&
            m.lane !== "agents" &&
            author(m) !== enterprise.enrolment.me?.login,
        );
  const [seen, setSeen] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [mentionEnd, setMentionEnd] = useState<number | null>(null);
  const picker = useRef<HTMLDivElement>(null);
  const [editing, edit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [postTo, setPostTo] = useState<"people" | "agents">(() => {
    try {
      return localStorage.getItem(combinedDestinationKey) === "agents" ? "agents" : "people";
    } catch {
      return "people";
    }
  });
  const postDestinationGroup = useId();
  const postsToAgents = lane === "agents" || (lane === "all" && postTo === "agents");
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingKey = useRef<{ text: string; key: string; agents: boolean } | null>(null);
  const last = items.at(-1)?.seq;
  const sentRead = useRef(root ? 0 : channel.me.readSeq);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advance only this person's private cursor to visible messages
  useEffect(() => {
    // The agents lane never moves the person's read position, so it never counts toward unread.
    if (!seen || query || lane === "agents" || seen <= sentRead.current || !channel.me.member)
      return;
    sentRead.current = seen;
    void chatRpc
      .run(
        { environmentId, relayOrigin },
        {
          kind: "read",
          read: { conversationId: channel.id, ...(root ? { threadRootId: root } : {}), seq: seen },
        },
      )
      .catch((e) => {
        if (sentRead.current === seen) sentRead.current = 0;
        setError(chatErrorMessage(e));
      });
  }, [seen, query, root, lane, environmentId, relayOrigin, channel.id, channel.me.member]);
  function changeDraft(next: string, caret: number | null = null) {
    setMentionEnd(caret);
    if (pendingKey.current?.text !== next.trim()) pendingKey.current = null;
    setDraft(next);
  }
  async function write(action: ChannelAction) {
    if (busy) return false;
    setBusy(true);
    try {
      await chatRpc.run(enterprise.target, action);
      if (["join", "request", "cancelRequest"].includes(action.kind)) membershipChanged();
      refresh((n) => n + 1);
      setError("");
      setBusy(false);
      return true;
    } catch (e) {
      if (action.kind === "cancelRequest" || action.kind === "request") membershipChanged();
      if (action.kind === "post" && isDefinitiveChatRefusal(e)) pendingKey.current = null;
      setError(chatErrorMessage(e));
      setBusy(false);
      return false;
    }
  }
  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    const agents = !root && postsToAgents;
    const pending = pendingKey.current;
    const key = pending?.text === text && pending.agents === agents ? pending.key : randomUUID();
    if (!editing) pendingKey.current = { text, key, agents };
    if (
      await write(
        editing
          ? { kind: "edit", id: editing, text }
          : {
              kind: "post",
              id: channel.id,
              ...(root ? { root } : {}),
              text,
              key,
              // A reply has its root's lane, so only a top-level post names one.
              ...(agents ? { lane: "agents" as const } : {}),
            },
      )
    ) {
      if (tabId) keep(tabId);
      if (!editing && !root && lane === "all") {
        try {
          localStorage.setItem(combinedDestinationKey, postTo);
        } catch {
          // The selected destination still applies while this composer is open.
        }
      }
      edit(null);
      changeDraft("");
    }
  }
  function startEdit(m: ChatMessage) {
    edit(m.id);
    pendingKey.current = null;
    changeDraft(m.text);
    input.current?.focus();
  }
  const mention =
    mentionEnd === null ? null : /(?:^|\s)@([\w./-]*)$/.exec(draft.slice(0, mentionEnd));
  const matches = mention
    ? people.filter((p) => p.login.toLowerCase().startsWith(mention[1]!.toLowerCase())).slice(0, 12)
    : [];
  function insertMention(login: string) {
    const field = input.current;
    if (!field || mentionEnd === null || !mention) return;
    const end = draft[mentionEnd] === " " ? mentionEnd + 1 : mentionEnd;
    field.setRangeText("@" + login + " ", mentionEnd - mention[1]!.length - 1, end, "end");
    changeDraft(field.value);
    field.focus();
  }
  if (read.missing)
    return (
      <QuietLine
        fact={
          root
            ? "This thread isn't available. It may belong to a task you can't see."
            : "This channel is no longer available to you."
        }
      />
    );
  return (
    <>
      {read.error && <p role="alert">{read.error}</p>}
      {root && flags.includes("handoffs") && (
        <HandoffCards enterprise={enterprise} threadRootId={root} />
      )}
      <div data-chat-scroll>
        {read.value?.more && (
          <button onClick={() => setPages((n) => n + 1)}>Load more messages</button>
        )}
        {!last && read.value && !root && !query && !lane && channel.kind === "channel" ? (
          <section data-chat-empty>
            <h2>Welcome to #{channel.name}</h2>
            <p>No messages yet.</p>
          </section>
        ) : (
          !last && (
            <QuietLine
              fact={
                read.value
                  ? query
                    ? "No matching messages."
                    : lane === "agents"
                      ? "No agent messages yet."
                      : "No messages yet."
                  : "Loading messages."
              }
            />
          )
        )}
        {items.length > 0 && (
          <LegendList
            data={items}
            keyExtractor={(m) => m.id}
            estimatedItemSize={82}
            className="min-h-0 flex-1"
            initialScrollIndex={
              items.some((m) => m.id === focus)
                ? items.findIndex((m) => m.id === focus)
                : unreadIndex < 0
                  ? items.length - 1
                  : unreadIndex
            }
            maintainScrollAtEnd
            onViewableItemsChanged={({ viewableItems }) => {
              setSeen(Math.max(0, ...viewableItems.map((t) => t.item.seq)));
            }}
            renderItem={({ item: m, index }) => {
              const task = m.taskRef && tasks.get(m.taskRef);
              const line = sentence(m);
              const prior = items[index - 1];
              const date = new Date(m.createdAt);
              const newDay =
                !prior || date.toDateString() !== new Date(prior.createdAt).toDateString();
              const group =
                newDay ||
                !prior ||
                author(prior) !== author(m) ||
                // A change of lane starts a new header, so an agent's post there is marked.
                prior.lane !== m.lane ||
                index === unreadIndex;
              return (
                <article
                  data-chat-row
                  data-index={index}
                  data-chat-agent-post={m.lane === "agents" ? "" : undefined}
                  data-chat-focused={m.id === focus || undefined}
                  key={m.id}
                >
                  {newDay && <div data-chat-day>{day.format(date)}</div>}
                  {index === unreadIndex && <div data-chat-new>New messages</div>}
                  <div data-chat-message>
                    <div data-chat-avatar data-hidden={!group}>
                      {author(m).slice(0, 2).toUpperCase()}
                    </div>
                    <div data-chat-content>
                      {group && (
                        <div data-chat-by>
                          <strong>{author(m)}</strong>
                          {flags.includes("agents") && m.author.kind === "agent" && (
                            <small>
                              Agent · {m.author.provider} · on behalf of {m.author.ownerLogin}
                            </small>
                          )}
                          <time dateTime={m.createdAt}>{time.format(date)}</time>
                          {lane === "all" && m.lane === "agents" && (
                            <small data-chat-lane-mark>Agents lane</small>
                          )}
                        </div>
                      )}
                      {m.deleted ? (
                        <DeletedMessage
                          id={m.id}
                          target={enterprise.target}
                          showDetails={
                            flags.includes("chat_policy") &&
                            channel.kind === "channel" &&
                            (channel.me.can.manage ||
                              enterprise.enrolment.me?.permissions.includes("relay.admin") === true)
                          }
                        />
                      ) : m.ask &&
                        m.ask.to.kind !== "person" &&
                        flags.includes(m.ask.kind === "review" ? "reviews" : "agent_asks") ? (
                        <AskCard
                          ask={m.ask}
                          currentHead={
                            m.ask.pr &&
                            [...tasks.values()]
                              .flatMap((c) => c.prs)
                              .find((p) => matchesReview(p, m.ask?.pr))?.headSha
                          }
                          viewer={enterprise.enrolment.me?.login}
                          startReview={() =>
                            chatRpc.run(enterprise.target, { kind: "startReview", id: m.ask!.id })
                          }
                          postReview={
                            flags.includes("promote")
                              ? () =>
                                  chatRpc.run(enterprise.target, {
                                    kind: "postReview",
                                    id: m.ask!.id,
                                  })
                              : undefined
                          }
                          names={new Map(people.map((person) => [person.id, person.login]))}
                          taskTitle={tasks.get(m.ask.taskRef ?? "")?.task.title}
                        />
                      ) : line ? (
                        <SystemLine {...line} relayText={m.text} />
                      ) : (
                        <Markdown text={m.text} />
                      )}
                      {!m.deleted && flags.includes("task_links") && m.taskRef && (
                        <div className="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-xs">
                          {task ? (
                            <button
                              type="button"
                              className="text-left hover:underline"
                              onClick={() => openTask(task.task)}
                            >
                              {task.task.title}
                            </button>
                          ) : (
                            // The relay keeps a chip only for a task this person may see.
                            "Task"
                          )}
                          {task && task.lease && (
                            <LeaseChip
                              holder={task.lease.holder.login}
                              staleAt={task.lease.staleAt}
                              state={
                                task.lease.state === "active" || task.lease.state === "paused"
                                  ? task.lease.state
                                  : "stale"
                              }
                            />
                          )}
                        </div>
                      )}
                      {!m.deleted && flags.includes("agents") && m.progress && (
                        <section data-agent-progress>
                          <strong>
                            {m.progress.state === "stale"
                              ? "Cannot reach this agent"
                              : m.progress.state}
                          </strong>
                          <ul>
                            {m.progress.steps.map((step) => (
                              <li key={step.title}>
                                {step.title} · {step.state}
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}
                      {!m.deleted && recipesOffered(flags) && m.ask?.answer && (
                        <RecipeRunLink
                          target={enterprise.target}
                          revision={enterprise.feed.chatRevision}
                          card={{
                            conversationId: m.conversationId,
                            match: { kind: "ask", askId: m.ask.id },
                          }}
                        />
                      )}
                      {!m.deleted && flags.includes("agents") && m.card && (
                        <section data-agent-card data-tone={m.card.tone}>
                          <strong>{m.card.title}</strong>
                          <dl>
                            {m.card.fields.map((f) => {
                              const source = recipeOriginalAskHref(m, f);
                              return (
                                <div key={f.label}>
                                  <dt>{f.label}</dt>
                                  <dd>
                                    {source ? <a href={source}>Open original ask</a> : f.value}
                                  </dd>
                                </div>
                              );
                            })}
                          </dl>
                          {recipesOffered(flags) &&
                            m.card.title === "Recipe run" &&
                            m.author.kind === "agent" &&
                            m.author.provider === "recipe" &&
                            m.author.ownerLogin === enterprise.enrolment.me?.login && (
                              <RecipeRunLink
                                target={enterprise.target}
                                revision={enterprise.feed.chatRevision}
                                card={{
                                  conversationId: m.conversationId,
                                  match: {
                                    kind: "run",
                                    handleId: m.author.id,
                                    label:
                                      m.card.fields.find((field) => field.label === "Run")?.value ??
                                      "",
                                  },
                                }}
                              />
                            )}
                          {m.card.links
                            .filter(
                              (l) =>
                                /^https:\/\//i.test(l.url) ||
                                (flags.includes("task_links") &&
                                  /^\/relay\/v1\/tasks\/[\w-]{1,64}$/.test(l.url)),
                            )
                            .map((l) => (
                              <a
                                key={l.url}
                                href={new URL(l.url, relayOrigin).href}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {l.label}
                              </a>
                            ))}
                        </section>
                      )}
                      {m.editedAt && !m.deleted && <small>Edited</small>}
                      {flags.includes("threads") && !root && m.replyCount > 0 && (
                        <button data-chat-replies onClick={() => open(m.id)}>
                          <ReplyAvatars enterprise={enterprise} message={m} />
                          {m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}
                          {m.lastReplyAt && (
                            <>
                              {" "}
                              · <RelativeTime at={m.lastReplyAt} prefix="last" />
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    {flags.includes("reactions") && m.reactions.length > 0 && (
                      <div>
                        {m.reactions.map((r) => (
                          <button
                            key={r.emoji}
                            disabled={busy}
                            aria-pressed={r.mine}
                            onClick={() =>
                              void write({
                                kind: "reaction",
                                id: m.id,
                                emoji: r.emoji,
                                add: !r.mine,
                              })
                            }
                          >
                            {r.emoji} {r.count}
                          </button>
                        ))}
                      </div>
                    )}
                    <details data-chat-actions>
                      <summary aria-label="Message actions">⋯</summary>
                      <div>
                        {!m.deleted && enterprise.feed.chatFlags?.includes("reactions") && (
                          <button
                            disabled={busy}
                            aria-label="React with thumbs up"
                            onClick={() =>
                              void write({
                                kind: "reaction",
                                id: m.id,
                                emoji: "👍",
                                add: !m.reactions.find((r) => r.emoji === "👍")?.mine,
                              })
                            }
                          >
                            👍
                          </button>
                        )}
                        {!m.deleted && enterprise.feed.chatFlags?.includes("promote") && (
                          <PostToTracker
                            message={m.text}
                            enterprise={enterprise}
                            id={m.id}
                            linked={
                              m.taskRef ??
                              (root ? items.find((item) => item.id === root)?.taskRef : undefined)
                            }
                          />
                        )}
                        {flags.includes("threads") && !root && (
                          <button onClick={() => open(m.id)}>Reply in thread</button>
                        )}
                        <button
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(
                                new URL(chatHref(channel.id, root, m.id), location.origin).href,
                              )
                              .catch((e) => setError(chatErrorMessage(e)))
                          }
                        >
                          Copy link
                        </button>
                        {!m.deleted &&
                          m.author.kind === "person" &&
                          m.author.login === enterprise.enrolment.me?.login && (
                            <button onClick={() => startEdit(m)}>Edit</button>
                          )}
                        {!m.deleted &&
                          ((m.author.kind === "person" &&
                            m.author.login === enterprise.enrolment.me?.login) ||
                            (channel.kind === "channel" &&
                              m.author.kind !== "system" &&
                              enterprise.enrolment.me?.permissions.includes(
                                "chat.deleteOthers",
                              ))) && (
                            <button
                              disabled={busy}
                              onClick={() => void write({ kind: "delete", id: m.id })}
                            >
                              Delete
                            </button>
                          )}
                      </div>
                    </details>
                  </div>
                </article>
              );
            }}
          />
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!channel.archived && (root ? channel.me.can.reply : channel.me.can.post) ? (
        <form
          data-chat-composer
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {editing && (
            <button
              type="button"
              onClick={() => {
                edit(null);
                changeDraft("");
              }}
            >
              Cancel edit
            </button>
          )}
          {matches.length > 0 && (
            <div data-chat-picker ref={picker}>
              {matches.map((p, index) => (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => insertMention(p.login)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setMentionEnd(null);
                      input.current?.focus();
                    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      const next = index + (e.key === "ArrowDown" ? 1 : -1);
                      (picker.current?.querySelectorAll("button")[next] ?? input.current)?.focus();
                    }
                  }}
                >
                  @{p.login}
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            disabled={busy}
            value={draft}
            aria-label={
              root
                ? "Thread reply"
                : postsToAgents
                  ? "Agents lane message"
                  : channel.kind === "dm"
                    ? "Direct message"
                    : "Channel message"
            }
            placeholder={
              root
                ? "Reply in thread"
                : postsToAgents
                  ? "Ask the subscribed agents"
                  : "Message " + conversationTitle(channel, enterprise.enrolment.me?.login)
            }
            onChange={(e) => changeDraft(e.target.value, e.target.selectionStart)}
            onSelect={(e) => {
              if (
                e.currentTarget.selectionStart !== mentionEnd ||
                e.currentTarget.selectionEnd !== mentionEnd
              )
                setMentionEnd(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (matches.length && e.key === "Escape") {
                e.stopPropagation();
                e.preventDefault();
                setMentionEnd(null);
                return;
              }
              if (matches.length && !e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                const index = e.key === "ArrowDown" ? 0 : matches.length - 1;
                picker.current?.querySelectorAll("button")[index]?.focus();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              } else if (e.key === "ArrowUp" && !draft) {
                const own = items.findLast(
                  (m) =>
                    !m.deleted &&
                    m.author.kind === "person" &&
                    m.author.login === enterprise.enrolment.me?.login,
                );
                if (own) {
                  e.preventDefault();
                  startEdit(own);
                }
              }
            }}
          />
          {lane === "all" && !root && (
            <fieldset data-chat-post-to>
              <legend>Post to</legend>
              {(["people", "agents"] as const).map((to) => (
                <label key={to}>
                  <input
                    type="radio"
                    name={postDestinationGroup}
                    checked={postTo === to}
                    disabled={busy}
                    onChange={() => setPostTo(to)}
                  />
                  {to === "people" ? "People" : "Agents lane"}
                </label>
              ))}
            </fieldset>
          )}
          <button aria-label="Send message" disabled={busy || !draft.trim()}>
            <SendIcon size={16} />
          </button>
        </form>
      ) : (
        <div data-chat-composer>
          {channel.archived ? (
            "This channel is archived."
          ) : channel.kind === "channel" && channel.me.request ? (
            <>
              <RelativeTime prefix="Request sent" at={channel.me.request.createdAt} />
              <RequestControl channel={channel} busy={busy} change={write} />
            </>
          ) : channel.kind === "channel" && channel.me.can.join ? (
            <>
              <span>Join #{channel.name} to post</span>
              <button disabled={busy} onClick={() => void write({ kind: "join", id: channel.id })}>
                Join
              </button>
            </>
          ) : channel.kind === "channel" && channel.me.can.request ? (
            <>
              <span>Ask to join #{channel.name}</span>
              <RequestControl channel={channel} busy={busy} change={write} />
            </>
          ) : (
            composerRestriction(channel)
          )}
        </div>
      )}
    </>
  );
}

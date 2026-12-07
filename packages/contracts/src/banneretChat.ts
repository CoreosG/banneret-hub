import {
  ChatAnswerMode,
  ChatReviewFinding,
  ChatReviewPolicy,
  EffectiveChatAnswerMode,
} from "./banneretChatPolicy.ts";
import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";
import { BANNERET_CHAT_WRITE_TOOLS } from "./leaseProtocol.ts";
import { TakeChoice } from "./taskLeases.ts";
import type { OrchestrationV2TurnItem } from "./orchestrationV2.ts";

export const ChatPerson = Schema.Struct({ id: Schema.String, login: Schema.String });
export type ChatPerson = typeof ChatPerson.Type;

const RoleId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,31}$/));
export const RoleRef = Schema.Struct({ id: RoleId, name: Schema.NonEmptyString });
export const Admission = Schema.Literals(["member", "outside"]);
export const ChatWake = Schema.Literals(["everyone", "owner", "nobody"]);
export const ChatAccess = Schema.Struct({
  visibility: Schema.Literals(["public", "private"]),
  join: Schema.Literals(["open", "request", "invite"]),
  outsiders: Schema.Literals(["none", "invited", "listed"]),
  post: Schema.Literals(["everyone", "roles", "managers"]),
  postRoles: Schema.optionalKey(Schema.Array(RoleId)),
  replies: Schema.Literals(["everyone", "same_as_post"]),
  invite: Schema.Literals(["members", "managers"]),
}).check(
  Schema.makeFilter(
    (a) =>
      (a.visibility === "public" || (a.join === "invite" && a.outsiders !== "listed")) &&
      (a.post === "roles" ? !!a.postRoles?.length : a.postRoles === undefined),
  ),
);
export const ChatLaneDescription = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(240),
);
export const ChatLaneView = Schema.Literals(["separate", "combined"]);
export type ChatLaneView = typeof ChatLaneView.Type;
export const ChatLaneViewSet = Schema.Struct({ laneView: ChatLaneView });
export type ChatLaneViewSet = typeof ChatLaneViewSet.Type;
export const ChatAgentLane = Schema.Struct({
  agentLane: Schema.Boolean,
  description: Schema.optionalKey(ChatLaneDescription),
});
export type ChatAgentLane = typeof ChatAgentLane.Type;

export const ChatMember = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["person"]),
    id: Schema.String,
    login: Schema.String,
    role: RoleRef,
    admission: Admission,
  }),
  Schema.Struct({
    kind: Schema.Literals(["agent"]),
    id: Schema.String,
    handle: Schema.String,
    ownerLogin: Schema.String,
    agentLane: Schema.optionalKey(Schema.Boolean),
    description: Schema.optionalKey(ChatLaneDescription),
  }),
]);
export type ChatMember = typeof ChatMember.Type;

export const ChatMe = Schema.Struct({
  can: Schema.Struct({
    read: Schema.Boolean,
    post: Schema.Boolean,
    reply: Schema.Boolean,
    join: Schema.Boolean,
    request: Schema.Boolean,
    invite: Schema.Boolean,
    manage: Schema.Boolean,
    openToOutside: Schema.Boolean,
  }),
  request: Schema.optionalKey(Schema.Struct({ id: Schema.String, createdAt: Schema.String })),
  member: Schema.Boolean,
  notify: Schema.Literals(["all", "mentions", "nothing"]),
  muted: Schema.Boolean,
  /** Present while the caller has pinned the conversation. Pins sort ascending, in the order pinned. */
  pin: Schema.optionalKey(PositiveInt),
  readSeq: Schema.Int,
  unread: Schema.Int,
  mentions: Schema.Int,
  laneView: Schema.optionalKey(ChatLaneView),
});
export type ChatMe = typeof ChatMe.Type;

export const ChatConversation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["channel"]),
    name: Schema.String,
    defaultChannel: Schema.optionalKey(Schema.Literal(true)),
    access: ChatAccess,
    managers: Schema.Array(ChatPerson),
    id: Schema.String,
    purpose: Schema.String,
    agents: Schema.Literals(["allowed", "mentions_only", "off"]),
    memberCount: Schema.Struct({ people: Schema.Int, agents: Schema.Int }),
    archived: Schema.Boolean,
    lastSeq: Schema.Int,
    me: ChatMe,
  }),
  Schema.Struct({
    kind: Schema.Literals(["dm"]),
    private: Schema.Literal(true),
    members: Schema.Array(ChatMember),
    agentReaders: Schema.Array(Schema.Struct({ personId: Schema.String, login: Schema.String })),
    id: Schema.String,
    purpose: Schema.String,
    agents: Schema.Literals(["allowed", "mentions_only", "off"]),
    memberCount: Schema.Struct({ people: Schema.Int, agents: Schema.Int }),
    archived: Schema.Boolean,
    lastSeq: Schema.Int,
    me: ChatMe,
  }),
]);
export type ChatConversation = typeof ChatConversation.Type;

export const ChatCard = Schema.Struct({
  title: Schema.String,
  tone: Schema.Literals(["ok", "warn", "error", "info"]),
  fields: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  links: Schema.Array(Schema.Struct({ label: Schema.String, url: Schema.String })),
});
export type ChatCard = typeof ChatCard.Type;

export const ChatProgress = Schema.Struct({
  state: Schema.Literals(["working", "stale", "done", "blocked", "stopped"]),
  steps: Schema.Array(Schema.Struct({ title: Schema.String, state: Schema.String })),
});
export type ChatProgress = typeof ChatProgress.Type;

export const AskTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("person"),
    person: ChatPerson,
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    handle: Schema.String,
    owner: ChatPerson,
  }),
  // An agent of this person that the person's own Hub chooses. `handle` is the choice, and only the
  // owner's views carry it: the asker and the reply thread see the owner alone.
  Schema.Struct({
    kind: Schema.Literal("routed"),
    owner: ChatPerson,
    handle: Schema.optionalKey(Schema.String),
    /** The home thread's channel, so the owner can add the agent there. Owner views only, with `handle`. */
    conversationId: Schema.optionalKey(Schema.String),
  }),
]);
export type AskTarget = typeof AskTarget.Type;

/** Advertised in `chat.flags` by a relay that takes `to: {kind: "routed"}` and `POST /chat/asks/{id}/target`. */
export const AGENT_ASK_ROUTING_FLAG = "agent_ask_routing";

/** The answering owner's choice of agent for a routed ask that waits for them (`POST /chat/asks/{id}/target`). */
export const ChatAskTarget = Schema.Struct({
  handle: Schema.String,
  /** A route a Hub proposes on its own: it applies only while no agent is set, and then the first wins. */
  ifUnset: Schema.optionalKey(Schema.Boolean),
  /** The owner's machine accepts a `ruleMatch` ask by rule while it routes it. */
  byRule: Schema.optionalKey(Schema.Literal(true)),
});
export type ChatAskTarget = typeof ChatAskTarget.Type;

/**
 * What the owner's Hub shows on a routed ask's card: the agent that will answer and the owner's own agents to
 * change it to. Read through the Hub only; the relay never sees it.
 */
export const AskRouteView = Schema.Struct({
  /** The ask's home channel, which an agent that cannot post there is added to by the owner's own step. */
  channel: Schema.optionalKey(Schema.Struct({ name: Schema.String, admitsAgents: Schema.Boolean })),
  /** Null when no rule found an agent: the ask waits for the owner to choose one. */
  current: Schema.NullOr(
    Schema.Struct({
      handle: Schema.String,
      label: Schema.String,
      /** The rule that found it, or `chosen` for the owner's own pick. */
      why: Schema.Literals(["worked", "project", "main", "chosen"]),
      /** It cannot post in the home channel until the owner adds it there, a step of its own. */
      needsAdding: Schema.Boolean,
    }),
  ),
  /** False once the ask has moved, or a rule opened it. */
  changeable: Schema.Boolean,
  candidates: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      label: Schema.String,
      title: Schema.String,
      role: Schema.Literals(["main", "project", "chat"]),
      needsAdding: Schema.Boolean,
      unavailable: Schema.optionalKey(Schema.Literals(["paused", "unreachable"])),
    }),
  ),
});
export type AskRouteView = typeof AskRouteView.Type;

/** The agent that answers an ask: named by the asker, or chosen by the answering owner once it is. */
export const askHandle = (ask: { readonly to: AskTarget }): string | undefined =>
  ask.to.kind === "person" ? undefined : ask.to.handle;

export const AskPr = Schema.Struct({
  /** The code host's tracker kind (an open token; known: `github`). */
  tracker: Schema.String,
  host: Schema.String,
  /** The repository path on `host`; nested groups are allowed. */
  repo: Schema.String,
  number: PositiveInt,
  headSha: Schema.String,
});
export type AskPr = typeof AskPr.Type;

export const AskReceipt = Schema.Struct({
  handle: Schema.String,
  tokens: NonNegativeInt,
  seconds: NonNegativeInt,
  tools: Schema.Array(Schema.String),
});
export type AskReceipt = typeof AskReceipt.Type;

const AgentAskRule = Schema.Union([
  Schema.Struct({
    from: Schema.Struct({
      person: ChatPerson,
    }),
    kinds: Schema.Array(Schema.Literals(["question", "review", "handoff"])),
  }),
  Schema.Struct({
    from: Schema.Struct({
      agent: Schema.String,
    }),
    kinds: Schema.Array(Schema.Literals(["question"])),
  }),
  Schema.Struct({
    from: Schema.Struct({
      role: RoleRef,
    }),
    kinds: Schema.Array(Schema.Literals(["question"])),
  }),
]);
export type AgentAskRule = typeof AgentAskRule.Type;

/** Who accepts an ask that matches an auto rule: the relay at once, or the owner's machine through a signed request. */
export const AutoDecision = Schema.Literals(["relay", "owner_machine"]);
export type AutoDecision = typeof AutoDecision.Type;

export const AgentAskPolicy = Schema.Struct({
  answerMode: Schema.optionalKey(ChatAnswerMode),
  effectiveAnswerMode: Schema.optionalKey(EffectiveChatAnswerMode),
  default: Schema.Literals(["off", "approve"]),
  auto: Schema.Array(AgentAskRule),
  maxTokens: PositiveInt,
  maxSeconds: PositiveInt,
  /**
   * `relay` until the owner's machine takes the decision (a usage guard, a recipe's list or a daily cap). The relay
   * always sends it; the Hub reads a missing one as `relay`, so a relay that predates the field still decodes.
   */
  autoDecision: Schema.optionalKey(AutoDecision),
});
export type AgentAskPolicy = typeof AgentAskPolicy.Type;

export const AGENT_ASK_POLICY_PATCH_FLAG = "agent_ask_policy_patch";
export const AGENT_ASK_POLICY_UNAVAILABLE =
  "This relay does not support safe changes to ask settings.";

const AgentAskPolicyEdit = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("default"),
    value: AgentAskPolicy.fields.default,
  }),
  Schema.Struct({
    kind: Schema.Literal("limits"),
    answerMode: Schema.optionalKey(ChatAnswerMode),
    maxTokens: Schema.optionalKey(PositiveInt),
    maxSeconds: Schema.optionalKey(PositiveInt),
  }).check(
    Schema.makeFilter(
      ({ answerMode, maxTokens, maxSeconds }) =>
        answerMode !== undefined || maxTokens !== undefined || maxSeconds !== undefined,
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("autoDecision"),
    value: AutoDecision,
  }),
  Schema.Struct({
    kind: Schema.Literal("rule"),
    add: Schema.Boolean,
    rule: AgentAskRule.check(
      Schema.makeFilter(({ kinds }) => kinds.length > 0 && new Set(kinds).size === kinds.length),
    ),
  }),
]);
export type AgentAskPolicyEdit = typeof AgentAskPolicyEdit.Type;

export const ChatAsk = Schema.Struct({
  sameOwnerWarning: Schema.optionalKey(Schema.Boolean),
  reviewRound: Schema.optionalKey(NonNegativeInt),
  id: Schema.String,
  to: AskTarget,
  choices: Schema.Array(Schema.String),
  state: Schema.Literals([
    "waiting_owner",
    "open",
    "draft",
    "answered",
    "declined",
    "unanswered",
    "cancelled",
    "expired",
    "orphaned",
  ]),
  answerMessageId: Schema.optionalKey(Schema.String),
  kind: Schema.Literals(["question", "review"]),
  question: Schema.String,
  context: Schema.optionalKey(Schema.String),
  doneWhen: Schema.optionalKey(Schema.String),
  pr: Schema.optionalKey(AskPr),
  parentAskId: Schema.optionalKey(Schema.String),
  depth: PositiveInt,
  taskRef: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.Literals(["answer", "draft"])),
  decidedBy: Schema.optionalKey(ChatPerson),
  byRule: Schema.optionalKey(Schema.Boolean),
  /**
   * With `autoDecision: "owner_machine"`, an auto rule matched when the ask was made, and the ask waits for the
   * owner's machine to accept it by rule. On the answering owner's views only.
   */
  ruleMatch: Schema.optionalKey(Schema.Literal(true)),
  reason: Schema.optionalKey(Schema.String),
  answer: Schema.optionalKey(
    Schema.Struct({
      text: Schema.String,
      choice: Schema.optionalKey(Schema.String),
      verdict: Schema.optionalKey(Schema.Literals(["clean", "findings", "could_not_review"])),
      headSha: Schema.optionalKey(Schema.String),
      findings: Schema.optionalKey(Schema.Array(ChatReviewFinding)),
      by: Schema.Union([ChatPerson, Schema.String]),
    }),
  ),
  receipts: Schema.Array(AskReceipt),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  closedAt: Schema.optionalKey(Schema.String),
  onBehalfOf: ChatPerson,
  from: Schema.Struct({
    handle: Schema.String,
    owner: ChatPerson,
  }),
});
export type ChatAsk = typeof ChatAsk.Type;

export const ChatDecision = Schema.Union([
  Schema.Struct({
    allow: Schema.Literals(["once", "draft", "always"]),
    kinds: Schema.optionalKey(Schema.Array(Schema.Literals(["question", "review"]))),
  }),
  Schema.Struct({
    decline: Schema.Literal(true),
    reason: Schema.String,
  }),
  /** The owner's machine accepts a `ruleMatch` ask by rule. The relay checks the rule and the owner's state again. */
  Schema.Struct({ byRule: Schema.Literal(true) }),
]);
export type ChatDecision = typeof ChatDecision.Type;

export const ChatConfirm = Schema.Union([
  Schema.Struct({
    post: Schema.Literal(true),
    text: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    post: Schema.Literal(false),
  }),
]);
export type ChatConfirm = typeof ChatConfirm.Type;

export const ChatAsks = Schema.Struct({
  items: Schema.Array(ChatAsk),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatAsks = typeof ChatAsks.Type;

export const ChatNewHandoff = Schema.Struct({
  receipt: Schema.optionalKey(AskReceipt),
  taskId: Schema.String,
  to: ChatPerson,
  note: Schema.Struct({
    goal: Schema.String,
    done: Schema.String,
    next: Schema.String,
    risks: Schema.optionalKey(Schema.String),
  }),
  branch: Schema.optionalKey(Schema.String),
  headSha: Schema.optionalKey(Schema.String),
  expiresInSeconds: Schema.optionalKey(PositiveInt),
  threadRootId: Schema.optionalKey(Schema.String),
  asHandle: Schema.optionalKey(Schema.String),
  key: Schema.String,
});
export type ChatNewHandoff = typeof ChatNewHandoff.Type;

export const Handoff = Schema.Struct({
  byRule: Schema.optionalKey(Schema.Literal(true)),
  newThread: Schema.optionalKey(Schema.Literal(true)),
  fromMachineId: Schema.String,
  threadRootId: Schema.optionalKey(Schema.String),
  receipts: Schema.Array(AskReceipt),
  id: Schema.String,
  taskId: Schema.String,
  to: ChatPerson,
  note: Schema.Struct({
    goal: Schema.String,
    done: Schema.String,
    next: Schema.String,
    risks: Schema.optionalKey(Schema.String),
  }),
  branch: Schema.optionalKey(Schema.String),
  headSha: Schema.optionalKey(Schema.String),
  from: ChatPerson,
  fromHandle: Schema.optionalKey(Schema.String),
  state: Schema.Literals([
    "offered",
    "accepted",
    "declined",
    "withdrawn",
    "expired",
    "void",
    "closed",
  ]),
  outcome: Schema.optionalKey(Schema.Literals(["done", "lost"])),
  step: Schema.optionalKey(Schema.Literals(["waiting_release", "waiting_take"])),
  machineId: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  closedAt: Schema.optionalKey(Schema.String),
}).check(
  Schema.makeFilter(
    (h) =>
      !h.byRule ||
      (!!h.machineId && ["accepted", "withdrawn", "void", "closed"].includes(h.state)) ||
      "Rule acceptance requires a receiving machine and a prior acceptance.",
  ),
);
export type Handoff = typeof Handoff.Type;

const acceptOptions = {
  newThread: Schema.optionalKey(Schema.Literal(true)),
  receipt: Schema.optionalKey(AskReceipt),
};
export const HandoffAccept = Schema.Union([
  Schema.Struct({
    ...acceptOptions,
    byRule: Schema.Literal(true),
    machineId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    ...acceptOptions,
    byRule: Schema.optionalKey(Schema.Never),
    machineId: Schema.optionalKey(Schema.String),
  }),
]);
export type HandoffAccept = typeof HandoffAccept.Type;

export const HandoffReason = Schema.Struct({
  reason: Schema.optionalKey(Schema.String),
});
export type HandoffReason = typeof HandoffReason.Type;

export const ChatHandoffs = Schema.Struct({
  items: Schema.Array(Handoff),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatHandoffs = typeof ChatHandoffs.Type;

export const AgentPause = Schema.Struct({
  paused: Schema.Boolean,
});
export type AgentPause = typeof AgentPause.Type;

export const ChatAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["person"]), id: Schema.String, login: Schema.String }),
  Schema.Struct({
    kind: Schema.Literals(["agent"]),
    id: Schema.String,
    handle: Schema.String,
    ownerLogin: Schema.String,
    provider: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literals(["system"]) }),
]);
export type ChatAuthor = typeof ChatAuthor.Type;

export const ChatHandleRef = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  ownerLogin: Schema.String,
});
export type ChatHandleRef = typeof ChatHandleRef.Type;

/**
 * The facts of a system line (README, "System lines"). Every field is optional: the line's text is
 * complete on its own. `state` is the ask's or the hand-off's, and stays open here.
 */
export const ChatSystemDetail = Schema.Struct({
  actor: Schema.optionalKey(Schema.Union([ChatPerson, ChatHandleRef])),
  to: Schema.optionalKey(ChatPerson),
  askId: Schema.optionalKey(Schema.String),
  handoffId: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  byRule: Schema.optionalKey(Schema.Boolean),
  count: Schema.optionalKey(PositiveInt),
  title: Schema.optionalKey(Schema.String),
});
export type ChatSystemDetail = typeof ChatSystemDetail.Type;

export const ChatMessage = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  threadRootId: Schema.optionalKey(Schema.String),
  seq: Schema.Int,
  author: ChatAuthor,
  kind: Schema.Literals(["text", "progress", "ask", "system"]),
  text: Schema.String,
  card: Schema.optionalKey(ChatCard),
  systemEvent: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(ChatSystemDetail),
  progress: Schema.optionalKey(ChatProgress),
  ask: Schema.optionalKey(ChatAsk),
  taskRef: Schema.optionalKey(Schema.String),
  lane: Schema.optionalKey(Schema.Literals(["agents"])),
  mentions: Schema.Array(
    Schema.Struct({ kind: Schema.Literals(["person", "agent"]), id: Schema.String }),
  ),
  replyCount: Schema.Int,
  lastReplyAt: Schema.optionalKey(Schema.String),
  reactions: Schema.Array(
    Schema.Struct({ emoji: Schema.String, count: Schema.Int, mine: Schema.Boolean }),
  ),
  createdAt: Schema.String,
  editedAt: Schema.optionalKey(Schema.String),
  deleted: Schema.Boolean,
});
export type ChatMessage = typeof ChatMessage.Type;

export const ChatHandle = Schema.Struct({
  id: Schema.String,
  owner: ChatPerson,
  claimName: Schema.String,
  shortName: Schema.optionalKey(Schema.String),
  provider: Schema.String,
  machine: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
  }),
  reachable: Schema.Boolean,
  wake: Schema.Literals(["everyone", "owner", "nobody"]),
  paused: Schema.Boolean,
  kind: Schema.optionalKey(Schema.Literals(["agent", "recipe"])),
  lanes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        conversationId: Schema.String,
        description: Schema.optionalKey(ChatLaneDescription),
      }),
    ),
  ),
});
export type ChatHandle = typeof ChatHandle.Type;

export const ChatActiveProgress = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ handleId: Schema.String, threadRef: Schema.String, message: ChatMessage }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});

export const ChatDelivery = Schema.Struct({
  answerMode: Schema.optionalKey(EffectiveChatAnswerMode),
  threadRef: Schema.optionalKey(Schema.String),
  wake: ChatWake,
  wakes: Schema.Boolean,
  message: ChatMessage,
  id: Schema.String,
  handleId: Schema.String,
  messageId: Schema.String,
  machineId: Schema.String,
  reason: Schema.Literals(["answer", "mention", "dm", "follow", "ask", "ask_result"]),
  fromOwner: Schema.Boolean,
  state: Schema.Literals(["pending", "claimed", "consumed", "refused", "expired"]),
  expiresAt: Schema.String,
});
export type ChatDelivery = typeof ChatDelivery.Type;

export const ChatRead = Schema.Struct({
  conversationId: Schema.String,
  threadRootId: Schema.optionalKey(Schema.String),
  seq: Schema.Int,
});
export type ChatRead = typeof ChatRead.Type;

export const ChatChange = Schema.Union([
  Schema.Struct({
    seq: Schema.Int,
    kind: Schema.Literals(["message.created", "message.edited", "message.deleted"]),
    message: ChatMessage,
  }),
  Schema.Struct({ seq: Schema.Int, kind: Schema.Literals(["read.moved"]), read: ChatRead }),
  Schema.Struct({
    seq: Schema.Int,
    kind: Schema.Literals([
      "reaction",
      "member.added",
      "member.removed",
      "conversation.updated",
      "settings.updated",
      "request.updated",
      "access.updated",
      "ask.updated",
      "task_thread.linked",
      "handle.updated",
    ]),
    refId: Schema.String,
    conversationId: Schema.optionalKey(Schema.String),
  }),
]);
export type ChatChange = typeof ChatChange.Type;

export const ChatNotice = Schema.Struct({
  messageId: Schema.String,
  author: Schema.String,
  text: Schema.String,
});
export type ChatNotice = typeof ChatNotice.Type;

export const ChatChangedEvent = Schema.Struct({
  seq: Schema.Int,
  change: Schema.optionalKey(ChatChange),
  notice: Schema.optionalKey(ChatNotice),
});
export type ChatChangedEvent = typeof ChatChangedEvent.Type;

export const ChatDeliveryEvent = Schema.Struct({
  deliveryId: Schema.String,
  handleId: Schema.String,
});
export type ChatDeliveryEvent = typeof ChatDeliveryEvent.Type;

export const CHAT_PAUSE_CHANGED_EVENT = "chat.pause.changed";

export const ChatChanges = Schema.Struct({
  items: Schema.Array(ChatChange),
  nextSeq: Schema.Int,
  resync: Schema.Boolean,
});
export type ChatChanges = typeof ChatChanges.Type;

export const ChatConversations = Schema.Struct({
  items: Schema.Array(ChatConversation),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatConversations = typeof ChatConversations.Type;

export const ChatMessages = Schema.Struct({
  items: Schema.Array(ChatMessage),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatMessages = typeof ChatMessages.Type;

export const ChatMembers = Schema.Struct({
  items: Schema.Array(ChatMember),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatMembers = typeof ChatMembers.Type;

export const ChatHandles = Schema.Struct({
  items: Schema.Array(ChatHandle),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatHandles = typeof ChatHandles.Type;
export const ChatMentionHandles = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, login: Schema.String })),
  nextCursor: Schema.NullOr(Schema.String),
});

export function ownChatHandles(page: ChatHandles, ownerId: string): ChatHandles {
  return { ...page, items: page.items.filter((handle) => handle.owner.id === ownerId) };
}

export function chatMentionHandles(page: ChatHandles): typeof ChatMentionHandles.Type {
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((handle) => ({
      id: handle.id,
      login: handle.owner.login + "/" + (handle.shortName ?? handle.claimName),
    })),
  };
}

export const ChatDeliveries = Schema.Struct({
  items: Schema.Array(ChatDelivery),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatDeliveries = typeof ChatDeliveries.Type;

export const ChatSearch = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      messageId: Schema.String,
      conversationId: Schema.String,
      threadRootId: Schema.optionalKey(Schema.String),
      snippet: Schema.String,
      conversationName: Schema.String,
      createdAt: Schema.String,
      author: ChatAuthor,
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatSearch = typeof ChatSearch.Type;

export const ChatThread = Schema.Struct({
  root: ChatMessage,
  items: Schema.Array(ChatMessage),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ChatThread = typeof ChatThread.Type;

const droppedSeen = new Set<string>();
const MAX_DROPPED_SEEN = 500;

export interface LenientPage<P> {
  readonly page: P;
  /** Ids of the items that did not decode, every one of them. */
  readonly dropped: ReadonlyArray<string>;
  /** The dropped ids not reported before in this process: log these, so a bad item is logged once. */
  readonly fresh: ReadonlyArray<string>;
  /** How many items the relay sent, kept or not. */
  readonly received: number;
}

const droppedId = (item: unknown): string => {
  const source = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
  const id = source.id ?? source.seq;
  return typeof id === "string" || typeof id === "number" ? String(id) : "unknown";
};

/**
 * Decodes a page of the relay one item at a time. The page's own fields (cursor, thread root, change
 * watermark) must decode, or the whole call throws. An item that does not decode, such as a stored ask
 * written in an older shape, is dropped, so one bad row cannot hide the rest of the page.
 */
function lenientPage<P extends { readonly items: ReadonlyArray<unknown> }>(
  pageSchema: Schema.Decoder<P>,
  itemSchema: Schema.Decoder<P["items"][number]>,
) {
  const decodePage = Schema.decodeUnknownSync(pageSchema);
  const decodeItem = Schema.decodeUnknownOption(itemSchema);
  return (body: unknown): LenientPage<P> => {
    const items: unknown =
      typeof body === "object" && body !== null ? (body as { items?: unknown }).items : undefined;
    if (!Array.isArray(items))
      return { page: decodePage(body), dropped: [], fresh: [], received: 0 };
    const shell = decodePage({ ...(body as object), items: [] });
    const kept: Array<P["items"][number]> = [];
    const dropped: string[] = [];
    for (const item of items) {
      const decoded = decodeItem(item);
      if (decoded._tag === "Some") kept.push(decoded.value);
      else dropped.push(droppedId(item));
    }
    const fresh = dropped.filter((id) => !droppedSeen.has(id));
    for (const id of fresh) {
      if (droppedSeen.size >= MAX_DROPPED_SEEN) droppedSeen.clear();
      droppedSeen.add(id);
    }
    return {
      page: { ...shell, items: kept },
      dropped,
      fresh,
      received: items.length,
    };
  };
}

export const lenientAsks = lenientPage(ChatAsks, ChatAsk);
export const lenientMessages = lenientPage(ChatMessages, ChatMessage);
export const lenientThread = lenientPage(ChatThread, ChatMessage);
export const lenientDeliveries = lenientPage(ChatDeliveries, ChatDelivery);
export const lenientChanges = lenientPage(ChatChanges, ChatChange);

export const ChannelTemplate = Schema.Literals([
  "general",
  "team",
  "private",
  "announcement",
  "shared",
  "community",
]);
export const ChatCreate = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["channel"]),
    name: Schema.String,
    purpose: Schema.optionalKey(Schema.String),
    template: Schema.optionalKey(ChannelTemplate),
    access: Schema.optionalKey(ChatAccess),
    managers: Schema.optionalKey(Schema.Array(ChatPerson)),
    agents: Schema.optionalKey(Schema.Literals(["allowed", "mentions_only", "off"])),
  }).check(Schema.makeFilter((c) => (c.access === undefined) !== (c.template === undefined))),
  Schema.Struct({ kind: Schema.Literals(["dm"]), members: Schema.Array(Schema.String) }),
]);
export type ChatCreate = typeof ChatCreate.Type;

export const ChatPatch = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  purpose: Schema.optionalKey(Schema.String),
  access: Schema.optionalKey(ChatAccess),
  managers: Schema.optionalKey(Schema.Array(ChatPerson)),
  agents: Schema.optionalKey(Schema.Literals(["allowed", "mentions_only", "off"])),
  archived: Schema.optionalKey(Schema.Boolean),
});
export type ChatPatch = typeof ChatPatch.Type;

export const ChatSettings = Schema.Struct({
  agentWakeDefault: ChatWake,
  agentsReadMyDms: Schema.Boolean,
  agentAsks: AgentAskPolicy,
  agentsPaused: Schema.Boolean,
});
export type ChatSettings = typeof ChatSettings.Type;

export const ChatSettingsPatch = Schema.Struct({
  agentWakeDefault: Schema.optionalKey(ChatWake),
  agentsReadMyDms: Schema.optionalKey(Schema.Boolean),
  agentAskPolicyEdit: Schema.optionalKey(AgentAskPolicyEdit),
}).check(Schema.makeFilter((patch) => Object.keys(patch).length > 0));
export type ChatSettingsPatch = typeof ChatSettingsPatch.Type;

export const ChatSettingsView = Schema.Struct({
  ...ChatSettings.fields,
  preferencesEditable: Schema.Boolean,
});
export const CHAT_PREFERENCES_UNAVAILABLE =
  "This relay does not yet support changing chat preferences safely.";

export const RelayPauseState = Schema.Struct({
  agentsPaused: Schema.Boolean,
  companyPaused: Schema.Boolean,
});

export const RelayPauseCapability = Schema.Struct({
  pauseResource: Schema.optionalKey(Schema.Literal(true)),
});

export const ChatNotifications = Schema.Struct({
  notify: Schema.Literals(["all", "mentions", "nothing"]),
  muted: Schema.Boolean,
  laneView: Schema.optionalKey(ChatLaneView),
});
export type ChatNotifications = typeof ChatNotifications.Type;

export const ChatPost = Schema.Struct({
  conversationId: Schema.String,
  threadRootId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  card: Schema.optionalKey(ChatCard),
  taskRef: Schema.optionalKey(Schema.String),
  key: Schema.String,
  asHandle: Schema.optionalKey(Schema.String),
  lane: Schema.optionalKey(Schema.Literals(["people", "agents"])),
});
export type ChatPost = typeof ChatPost.Type;

export const ChatEdit = Schema.Struct({
  text: Schema.String,
  card: Schema.optionalKey(ChatCard),
  asHandle: Schema.optionalKey(Schema.String),
});
export type ChatEdit = typeof ChatEdit.Type;

export const ChatDeletion = Schema.Struct({
  messageId: Schema.String,
  deletedBy: ChatPerson,
  deletedAt: Schema.String,
});

/** The relay measures progress `steps` like a card: compact JSON, in UTF-8 bytes. */
export const CHAT_PROGRESS_STEPS_MAX_BYTES = 4096;

/** A relay refuses a larger search with 400 `search_query_too_long`. */
const CHAT_SEARCH_MAX_BYTES = 256;
const CHAT_SEARCH_MAX_TERMS = 16;
export const CHAT_SEARCH_TOO_LONG =
  "Search takes up to 16 words and filters, and 256 bytes. Shorten your search.";

// U+0085 is a space to the relay and not to `\s`.
const searchTerms = (query: string) => query.split(/[\s\u0085]+/u).filter(Boolean);

/** Whether `query`, sent as it is, is within both search limits. A repeated term counts each time. */
export const chatSearchFits = (query: string): boolean =>
  new TextEncoder().encode(query).length <= CHAT_SEARCH_MAX_BYTES &&
  searchTerms(query).length <= CHAT_SEARCH_MAX_TERMS;

/** Keeps whole terms from the start while they fit. For a query the Hub builds, filters first. */
export function trimChatSearch(query: string): string {
  let kept = "";
  for (const term of searchTerms(query)) {
    const next = kept ? kept + " " + term : term;
    if (!chatSearchFits(next)) break;
    kept = next;
  }
  return kept;
}

export const ChatWriteProgress = Schema.Struct({
  text: Schema.String,
  state: Schema.Literals(["working", "done", "blocked", "stopped"]),
  steps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ title: Schema.String, state: Schema.String })),
  ),
  asHandle: Schema.String,
});
export type ChatWriteProgress = typeof ChatWriteProgress.Type;

export const ChatThreadLocation = Schema.Struct({
  conversationId: Schema.String,
  threadRootId: Schema.String,
});

export const ChatTask = Schema.Struct({ taskRef: Schema.String });
export type ChatTask = typeof ChatTask.Type;

export const ChatNewAsk = Schema.Struct({
  receipt: Schema.optionalKey(AskReceipt),
  to: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("person"),
      person: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("agent"),
      handle: Schema.String,
    }),
    // An agent of this person, chosen later by the person's Hub (`ChatAskTarget`). Needs a shared thread.
    Schema.Struct({
      kind: Schema.Literal("routed"),
      person: Schema.String,
    }),
  ]),
  question: Schema.String,
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  threadRootId: Schema.optionalKey(Schema.String),
  taskRef: Schema.optionalKey(Schema.String),
  key: Schema.String,
  asHandle: Schema.String,
  kind: Schema.optionalKey(Schema.Literals(["question", "review"])),
  context: Schema.optionalKey(Schema.String),
  doneWhen: Schema.optionalKey(Schema.String),
  pr: Schema.optionalKey(AskPr),
  parentAskId: Schema.optionalKey(Schema.String),
  timeoutSeconds: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(604800))),
});
export type ChatNewAsk = typeof ChatNewAsk.Type;

export const ChatAnswer = Schema.Union([
  Schema.Struct({
    none: Schema.Literal(true),
    reason: Schema.String,
    asHandle: Schema.optionalKey(Schema.String),
    receipt: Schema.optionalKey(AskReceipt),
  }),
  Schema.Struct({
    text: Schema.optionalKey(Schema.String),
    choice: Schema.optionalKey(Schema.String),
    verdict: Schema.optionalKey(Schema.Literals(["clean", "findings", "could_not_review"])),
    headSha: Schema.optionalKey(Schema.String),
    findings: Schema.optionalKey(Schema.Array(ChatReviewFinding)),
    asHandle: Schema.optionalKey(Schema.String),
    receipt: Schema.optionalKey(AskReceipt),
  }),
]);
export type ChatAnswer = typeof ChatAnswer.Type;

export const ChatRegister = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["agent", "recipe"])),
  name: Schema.optionalKey(Schema.String),
  threadRef: Schema.optionalKey(Schema.String),
  provider: Schema.String,
  machineId: Schema.String,
  wake: Schema.optionalKey(ChatWake),
});
export type ChatRegister = typeof ChatRegister.Type;

export const ChatAct = Schema.Struct({ asHandle: Schema.String });
export type ChatAct = typeof ChatAct.Type;

export const ChatRefuse = Schema.Struct({ asHandle: Schema.String, reason: Schema.String });
export type ChatRefuse = typeof ChatRefuse.Type;

export const ChatPromotion = Schema.Struct({ text: Schema.String, link: Schema.String });
export type ChatPromotion = typeof ChatPromotion.Type;

export const CHAT_SECRET_SCAN_FLAG = "secret_scan";
export const SECRET_DETECTED = "secret_detected";
export const CHAT_SECRET_NOTICE = "This message looks like it contains a secret. It was not sent.";
const privateChatTool = new RegExp(`(?:^|[.:_ -])(?:${BANNERET_CHAT_WRITE_TOOLS.join("|")})$`);

// Tool items can be projected before the Hub knows the destination's policy or sees complete input.
export function chatToolHistoryInput(toolName: string | null, input: unknown): unknown {
  return toolName !== null && privateChatTool.test(toolName) ? "[redacted]" : input;
}

export function chatToolHistoryEvent<
  E extends { readonly type: string; readonly turnItem?: OrchestrationV2TurnItem },
>(event: E): E {
  const item = event.turnItem;
  if (event.type !== "turn_item.updated" || item?.type !== "dynamic_tool") return event;
  const input = chatToolHistoryInput(item.toolName, item.input);
  return input === item.input ? event : { ...event, turnItem: { ...item, input } };
}

export const SECRET_PATTERNS_UNAVAILABLE = "secret_patterns_unavailable";
export const CHAT_SECRET_PATTERNS_NOTICE =
  "Could not check for secrets. Try again when the relay is available.";
export const MAX_CHAT_SECRET_PATTERNS = 256;
export const SecretPatternVersion = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));
export const ChatSecretPattern = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,63}$/)),
  pattern: Schema.NonEmptyString,
  ignoreCase: Schema.Boolean,
});
export type ChatSecretPattern = typeof ChatSecretPattern.Type;

export const ChatSecretPatterns = Schema.Struct({
  version: SecretPatternVersion,
  patterns: Schema.Array(ChatSecretPattern).check(Schema.isMaxLength(MAX_CHAT_SECRET_PATTERNS)),
}).check(
  Schema.makeFilter(
    ({ patterns }) => new Set(patterns.map(({ id }) => id)).size === patterns.length,
  ),
);
export type ChatSecretPatterns = typeof ChatSecretPatterns.Type;

export const ChatLimits = Schema.Struct({
  maxChannels: Schema.optionalKey(PositiveInt),
  maxManagers: Schema.optionalKey(PositiveInt),
  maxChannelMembers: Schema.optionalKey(PositiveInt),
  reviewPolicy: Schema.optionalKey(ChatReviewPolicy),
  secretPatternVersion: Schema.optionalKey(SecretPatternVersion),
  /** `sha256:` + hex of the exact `GET /chat/secret-patterns` response bytes; signed with capabilities. */
  secretPatternDigest: Schema.optionalKey(SecretPatternVersion),
  boards: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        board: Schema.String,
        channel: Schema.String,
      }),
    ),
  ),
  maxTextBytes: Schema.Int,
  editWindowSeconds: Schema.Int,
  rate: Schema.Struct({
    postsPerMinute: Schema.Int,
    postsPerHour: Schema.Int,
    openAsks: Schema.Int,
    hopCap: Schema.Int,
    pairPerMinute: Schema.Int,
    agentAsks: Schema.Struct({
      answerMode: Schema.optionalKey(ChatAnswerMode),
      declineCooloff: Schema.optionalKey(Schema.NonEmptyString),
      pairOpen: Schema.Int,
      pairPerDay: Schema.Int,
      maxDepth: Schema.Int,
      sameQuestion: Schema.Int,
      declineCooloffSeconds: Schema.Int,
      defaultTimeoutSeconds: Schema.Int,
      maxTimeoutSeconds: Schema.Int,
    }),
    handoffs: Schema.Struct({
      expireAfterSeconds: Schema.Int,
      stallAfterSeconds: Schema.Int,
    }),
  }),
  retentionDays: Schema.Struct({
    channels: Schema.Int,
    dms: Schema.Int,
  }),
});
export type ChatLimits = typeof ChatLimits.Type;

const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const Page = { cursor: Schema.optionalKey(Schema.String) };
/** Which lane a read returns; absent is the people lane. */
const LaneRead = { lane: Schema.optionalKey(Schema.Literals(["agents", "all"])) };
export const ThreadChatAction = Schema.Struct({
  kind: Schema.Literal("threadChat"),
  thread: Schema.String,
  settings: Schema.optionalKey(Schema.Struct({ name: Schema.String, wake: ChatWake })),
});
/** The relay's named flags for delegated operations. Role payloads keep their open wire shape. */
const RoleFlag = Schema.optionalKey(Schema.Literal(true));
export const NamedRolePermissions = Schema.Struct({
  "chat.deleteOthers": RoleFlag,
  "health.details": RoleFlag,
  "usage.seeShared": RoleFlag,
  "enrolment.approve": RoleFlag,
  "pool.manage": RoleFlag,
  "alarms.critical": RoleFlag,
  "leases.releaseOthers": RoleFlag,
  "leases.takeover": RoleFlag,
  "requests.approve": RoleFlag,
  "board.signOff": RoleFlag,
  "persona.use": RoleFlag,
  "persona.assume": RoleFlag,
  "persona.approve": RoleFlag,
  "persona.reports": RoleFlag,
  "persona.manage": RoleFlag,
  "staff.tools": RoleFlag,
});
export type NamedRolePermission = keyof typeof NamedRolePermissions.Type;

export const RoleWrite = Schema.Struct({
  name: Schema.NonEmptyString,
  forOutside: Schema.Boolean,
  // The relay judges the values. A key added later may hold anything, and a save sends it back as read.
  permissions: Schema.Record(Schema.String, Schema.Unknown),
});
export const RoleDetail = Schema.Struct({
  ...RoleWrite.fields,
  ...RoleRef.fields,
  memberCount: Schema.Int,
  template: Schema.optionalKey(RoleId),
});
export type RoleDetail = typeof RoleDetail.Type;
/** One permission a role may hold, as the relay's catalog describes it. */
export const PermissionKey = Schema.Struct({
  id: Schema.NonEmptyString,
  // Open on purpose: a type this Hub does not know gets no control and keeps its stored value.
  type: Schema.String,
  label: Schema.NonEmptyString,
  group: Schema.NonEmptyString,
  outsideAllowed: Schema.Boolean,
  values: Schema.optionalKey(
    Schema.Array(Schema.Struct({ value: Schema.NonEmptyString, label: Schema.NonEmptyString })),
  ),
});
export type PermissionKey = typeof PermissionKey.Type;
export const RolesResponse = Schema.Struct({
  items: Schema.Array(RoleDetail),
  catalog: Schema.optionalKey(Schema.Array(PermissionKey)),
});
export const RoleAction = Schema.Union([
  Schema.Struct({ op: Schema.Literal("list") }),
  Schema.Struct({ op: Schema.Literals(["reset", "delete"]), id: RoleId }),
  Schema.Struct({ op: Schema.Literal("save"), id: RoleId, role: RoleWrite }),
  Schema.Struct({ op: Schema.Literal("assign"), person: Id, roleId: RoleId }),
]);
export const HandoffOfferInput = Schema.Struct({
  taskId: Id,
  to: ChatPerson,
  note: ChatNewHandoff.fields.note,
  branch: Schema.NonEmptyString,
  headSha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
  expiresInSeconds: Schema.optionalKey(PositiveInt),
  threadRootId: Schema.optionalKey(Id),
  key: Id,
});
export const ChatAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("handoffs"), ...Page }),
  Schema.Struct({ kind: Schema.Literal("offerHandoff"), offer: HandoffOfferInput }),
  Schema.Struct({
    kind: Schema.Literal("acceptHandoff"),
    id: Id,
    choice: Schema.optionalKey(TakeChoice),
  }),
  Schema.Struct({
    kind: Schema.Literals(["advanceHandoff", "withdrawHandoff"]),
    id: Id,
  }),
  Schema.Struct({ kind: Schema.Literal("declineHandoff"), id: Id, reason: Schema.NonEmptyString }),
  ThreadChatAction,
  Schema.Struct({ kind: Schema.Literal("directory"), ...Page }),
  Schema.Struct({ kind: Schema.Literal("requests"), id: Id, ...Page }),
  Schema.Struct({
    kind: Schema.Literal("request"),
    id: Id,
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literals(["cancelRequest", "approve", "decline"]), id: Id }),
  Schema.Struct({ kind: Schema.Literal("addMember"), id: Id, member: Id }),
  Schema.Struct({ kind: Schema.Literal("applyWake"), wake: ChatWake }),
  Schema.Struct({ kind: Schema.Literal("settings"), id: Id, patch: ChatPatch }),
  Schema.Struct({ kind: Schema.Literals(["handles", "ownHandles", "mentionHandles"]), ...Page }),
  Schema.Struct({
    kind: Schema.Literal("ownerAsks"),
    state: Schema.Literals(["waiting_owner", "draft"]),
    ...Page,
  }),
  Schema.Struct({
    kind: Schema.Literal("selfCheck"),
    pr: AskPr,
    thread: Schema.optionalKey(Id),
    key: Id,
  }),
  Schema.Struct({
    kind: Schema.Literal("officeAsks"),
    state: Schema.Literals(["waiting_owner", "open", "draft"]),
    ...Page,
  }),
  Schema.Struct({ kind: Schema.Literal("reviewAsks"), ...Page }),
  Schema.Struct({ kind: Schema.Literal("postReview"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("startReview"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("askDecision"), id: Id, decision: ChatDecision }),
  Schema.Struct({ kind: Schema.Literal("askConfirm"), id: Id, confirm: ChatConfirm }),
  // Hub-owned: the owner's Hub reads the route it proposes for a routed ask, and sets the agent that answers.
  // `pick` is the owner's choice so far, kept by the card until they approve.
  Schema.Struct({
    kind: Schema.Literal("askRoute"),
    id: Id,
    pick: Schema.optionalKey(Schema.String),
  }),
  // Sets the agent that answers. It never adds the agent to the channel.
  Schema.Struct({ kind: Schema.Literal("askChoose"), id: Id, handle: Schema.String }),
  // The owner's separate, explicit step: add that agent to the ask's home channel.
  Schema.Struct({ kind: Schema.Literal("askAddAgent"), id: Id, handle: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("dmSettings") }),
  Schema.Struct({ kind: Schema.Literal("deletion"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("setDmSettings"), settings: ChatSettingsPatch }),
  Schema.Struct({ kind: Schema.Literals(["join", "leave", "follow", "unfollow"]), id: Id }),
  Schema.Struct({
    kind: Schema.Literal("reaction"),
    id: Id,
    emoji: Schema.String,
    add: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("dm"), members: Schema.Array(Id) }),
  Schema.Struct({ kind: Schema.Literal("notifications"), id: Id, settings: ChatNotifications }),
  Schema.Struct({ kind: Schema.Literals(["pin", "unpin"]), id: Id }),
  Schema.Struct({ kind: Schema.Literal("search"), query: Schema.String, ...Page }),
  Schema.Struct({
    kind: Schema.Literal("promote"),
    id: Id,
    /** The task ref's tracker; the Hub posts through that tracker's driver. */
    tracker: Schema.String,
    scope: Schema.String,
    key: Schema.String,
    host: Schema.String,
    hubOrigin: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("around"), id: Id, message: Id, ...Page, ...LaneRead }),
  Schema.Struct({ kind: Schema.Literal("list"), ...Page }),
  Schema.Struct({ kind: Schema.Literal("messages"), id: Id, ...Page, ...LaneRead }),
  Schema.Struct({
    kind: Schema.Literals(["thread", "members", "replyPreview"]),
    id: Id,
    ...Page,
  }),
  Schema.Struct({
    kind: Schema.Literal("subscribeLane"),
    id: Id,
    agent: Id,
    lane: ChatAgentLane,
  }),
  Schema.Struct({ kind: Schema.Literal("laneView"), id: Id, view: ChatLaneView }),
  Schema.Struct({
    kind: Schema.Literal("create"),
    name: Schema.String,
    purpose: Schema.String,
    template: ChannelTemplate,
  }),
  Schema.Struct({
    kind: Schema.Literal("post"),
    id: Id,
    root: Schema.optionalKey(Id),
    text: Schema.String,
    key: Schema.String,
    lane: Schema.optionalKey(Schema.Literals(["people", "agents"])),
  }),
  Schema.Struct({ kind: Schema.Literal("answer"), id: Id, answer: ChatAnswer }),
  Schema.Struct({ kind: Schema.Literal("discuss"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("edit"), id: Id, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("delete"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("read"), read: ChatRead }),
]);
export type ChannelAction =
  | typeof ChatAction.Type
  | { readonly kind: "roles"; readonly action: typeof RoleAction.Type };
export const ChannelResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  Schema.Struct({
    ok: Schema.Literal(false),
    message: Schema.String,
    code: Schema.optionalKey(Schema.String),
    definitive: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type ChannelResult = typeof ChannelResult.Type;

const laneQuery = (action: { readonly lane?: "agents" | "all" | undefined }) =>
  action.lane ? "&lane=" + action.lane : "";

/** The device RPC permits only the people-channel calls implemented by the Hub. */
export function callChannel<A>(
  action: ChannelAction,
  call: (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    namespace?: "roles",
  ) => A,
): A {
  const page =
    "cursor" in action && action.cursor
      ? "?limit=100&cursor=" + encodeURIComponent(action.cursor)
      : "?limit=100";

  switch (action.kind) {
    case "handoffs":
      return call("GET", "handoffs" + page);
    case "declineHandoff":
      return call("POST", "handoffs/" + action.id + "/decline", { reason: action.reason });
    case "withdrawHandoff":
      return call("POST", "handoffs/" + action.id + "/withdraw", {});
    case "acceptHandoff":
    case "advanceHandoff":
    case "offerHandoff":
      throw new Error("Hand-off requires the owning Hub.");
    case "roles": {
      const r = action.action;
      switch (r.op) {
        case "list":
          return call("GET", "roles", undefined, "roles");
        case "save":
          return call("PUT", "roles/" + r.id, r.role, "roles");
        case "delete":
          return call("DELETE", "roles/" + r.id, undefined, "roles");
        case "reset":
          return call("POST", "roles/" + r.id + "/reset", undefined, "roles");
        case "assign":
          return call("PUT", "staff/" + r.person + "/role", { roleId: r.roleId }, "roles");
      }
    }
    case "settings":
      return call("PATCH", "conversations/" + action.id, action.patch);
    case "around":
      return call(
        "GET",
        "conversations/" +
          action.id +
          "/messages" +
          page +
          "&around=" +
          action.message +
          laneQuery(action),
      );
    case "search":
      return call("GET", "search" + page + "&q=" + encodeURIComponent(action.query));
    case "askRoute":
    case "askChoose":
    case "askAddAgent":
    case "selfCheck":
    case "startReview":
    case "postReview":
    case "promote":
      throw new Error("Posting requires the owning Hub.");
    case "threadChat":
      throw new Error("Thread chat settings require the owning Hub.");
    case "handles":
    case "ownHandles":
    case "mentionHandles":
      return call("GET", "handles" + page);
    case "directory":
      return call("GET", "directory" + page);
    case "requests":
      return call("GET", "conversations/" + action.id + "/requests" + page);
    case "request":
      return call("POST", "conversations/" + action.id + "/requests", { note: action.note });
    case "cancelRequest":
      return call("DELETE", "requests/" + action.id);
    case "approve":
    case "decline":
      return call("POST", "requests/" + action.id + "/" + action.kind);
    case "addMember":
      return call("PUT", "conversations/" + action.id + "/members/" + action.member);
    case "applyWake":
      return call("PUT", "me/agents/wake", { wake: action.wake });
    case "officeAsks":
      return call("GET", "asks" + page + "&state=" + action.state);
    case "reviewAsks":
      return call("GET", "asks" + page);
    case "ownerAsks":
      return call("GET", "asks" + page + "&role=owner&state=" + action.state);
    case "askDecision":
      return call("POST", "asks/" + action.id + "/decision", action.decision);
    case "askConfirm":
      return call("POST", "asks/" + action.id + "/confirm", action.confirm);
    case "deletion":
      return call("GET", "messages/" + action.id + "/deletion");
    case "dmSettings":
      return call("GET", "me/settings");
    case "setDmSettings":
      return call("PATCH", "me/settings", action.settings);
    case "follow":
    case "unfollow":
      return call(action.kind === "follow" ? "PUT" : "DELETE", "threads/" + action.id + "/follow");
    case "reaction":
      return call(
        action.add ? "PUT" : "DELETE",
        "messages/" + action.id + "/reactions/" + encodeURIComponent(action.emoji),
      );
    case "pin":
    case "unpin":
      return call(action.kind === "pin" ? "PUT" : "DELETE", "conversations/" + action.id + "/pin");
    case "join":
    case "leave":
      return call(
        action.kind === "join" ? "PUT" : "DELETE",
        "conversations/" + action.id + "/members/@me",
      );
    case "list":
      return call("GET", "conversations" + page);
    case "members":
      return call("GET", "conversations/" + action.id + "/members" + page);
    case "messages":
      return call("GET", "conversations/" + action.id + "/messages" + page + laneQuery(action));
    case "subscribeLane":
      return call("PUT", "conversations/" + action.id + "/members/" + action.agent, action.lane);
    case "laneView":
      return call("PUT", "conversations/" + action.id + "/settings", { laneView: action.view });
    case "replyPreview":
      return call("GET", "threads/" + action.id + "?limit=3");
    case "thread":
      return call("GET", "threads/" + action.id + page);
    case "post":
      return call("POST", "messages", {
        conversationId: action.id,
        threadRootId: action.root,
        text: action.text,
        key: action.key,
        ...(action.lane ? { lane: action.lane } : {}),
      });
    case "dm":
      return call("POST", "conversations", { kind: "dm", members: action.members });
    case "notifications":
      return call("PUT", "conversations/" + action.id + "/settings", action.settings);
    case "create":
      return call("POST", "conversations", {
        kind: "channel",
        name: action.name,
        purpose: action.purpose,
        template: action.template,
      });
    case "answer":
      return call("POST", "asks/" + action.id + "/answer", action.answer);
    case "discuss":
      return call("PUT", "tasks/" + action.id + "/thread");
    case "edit":
      return call("PATCH", "messages/" + action.id, { text: action.text });
    case "delete":
      return call("DELETE", "messages/" + action.id);
    case "read":
      return call("POST", "read", action.read);
  }
}

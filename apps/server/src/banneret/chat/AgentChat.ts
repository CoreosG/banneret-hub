// @effect-diagnostics nodeBuiltinImport:off - stable synchronous SHA-256 identifiers shared with delivery receipt validation.
import * as NodeCrypto from "node:crypto";
import {
  ChatConversations,
  ChatHandle,
  ChatHandles,
  ChatMembers,
  type ChatMember,
  ChatAsks,
  ChatSettings,
  ChatDeliveries,
  ChatThread,
  OrchestratorMcpFailure,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type { BanneretEnrolment, RelayEnrolment } from "../relay/Enrolment.ts";

export const handleId = (thread: string) =>
  "h_" + NodeCrypto.createHash("sha256").update(thread).digest("hex").slice(0, 40);
export const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const decodeConversations = Schema.decodeUnknownEffect(ChatConversations);
const decodeId = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }));
const decodeInbox = Schema.decodeUnknownEffect(ChatDeliveries);
const decodeThread = Schema.decodeUnknownEffect(ChatThread);
const decodeMembers = Schema.decodeUnknownEffect(ChatMembers);
const decodeHandle = Schema.decodeUnknownEffect(ChatHandle);
const decodeHandlePage = Schema.decodeUnknownEffect(ChatHandles);

const handleLabel = (handle: ChatHandle) =>
  handle.owner.login + "/" + (handle.shortName ?? handle.claimName);

type ChannelRow = Extract<ChatConversations["items"][number], { kind: "channel" }>;
type AgentMember = Extract<ChatMember, { kind: "agent" }>;

/** A channel the agent is a member of, with every agent in it. */
export interface AgentChannel {
  readonly id: string;
  readonly name: string;
  readonly mentionsOnly: boolean;
  readonly agents: ReadonlyArray<AgentMember>;
}

/** This agent in a refusal, when its own handle cannot be read. */
const unknownSelf = { handle: "your agent", ownerLogin: "your owner" };

const channelPlace = (channel: ChannelRow | undefined) =>
  channel ? "#" + channel.name : "the channel of your thread";

/** The agent being asked, for a refusal about it. */
interface Asked {
  readonly ownerLogin: string;
  readonly noHome: Effect.Effect<string>;
}

/** What a refused chat call tells the agent. */
const refusal = (
  error: { readonly code?: string | undefined; readonly message: string },
  path: string,
  asked: Asked | undefined,
): Effect.Effect<string> => {
  if (error.code === "agent_ask_no_home")
    return (
      asked?.noHome ??
      Effect.succeed(
        "Each agent's owner must add their agent to the same channel with Add my agents, then ask in a thread there.",
      )
    );
  if (error.code === "agent_ask_off" && asked)
    return Effect.succeed(asked.ownerLogin + " doesn't take asks from other people's agents.");
  if (error.code === "review_same_owner" && path === "asks")
    return Effect.succeed(
      "Choose another person’s reviewer. This agent’s owner wrote the pull request or holds the task lease.",
    );
  return Effect.succeed(error.message);
};

/** The provider's name in a handle and in a lease claim, from its driver. */
export const providerName = (driver: string) =>
  driver === "claudeAgent" ? "claude" : driver === "codex" ? "codex" : driver;

/** The chat client of one thread of a company this machine joined. */
export const threadChat = Effect.fn("BanneretAgentChat.threadChat")(function* (input: {
  readonly enrolment: (typeof BanneretEnrolment)["Service"];
  readonly providers: Option.Option<(typeof ProviderRegistry)["Service"]>;
  readonly thread: { readonly threadId: ThreadId; readonly providerInstanceId: ProviderInstanceId };
  readonly relayOrigin: string;
}) {
  const device = yield* input.enrolment.relay(input.relayOrigin);
  if (!device) return yield* invalid("Join the company to use chat.");
  const status = yield* device.status;
  if (!status.machineId) return yield* invalid("This machine is not enrolled.");
  const known = Option.isNone(input.providers)
    ? undefined
    : (yield* input.providers.value.getProviders).find(
        (p) => p.instanceId === input.thread.providerInstanceId,
      );
  return chatClient(
    device,
    input.thread.threadId,
    providerName(known?.driver ?? "agent"),
    status.machineId,
  );
});

/** The reads a relay serves as an agent. */
type AgentRead =
  | "search"
  | "conversations"
  | `conversations/${string}/members`
  | `conversations/${string}/messages`
  | `threads/${string}`;

/**
 * The only lookups an agent's turn makes as its owner, without `asHandle`: the relay refuses it on them
 * with 403 (README, "Agent calls and asHandle"). The Hub uses what they answer and never hands it to
 * the agent. Add nothing here that returns message text.
 */
type OwnerLookup = "me/settings" | `handles?${string}` | `asks?role=answerer&state=open&${string}`;

/**
 * An agent's chat calls. A relay call without `asHandle` has all of its owner's rights, among them
 * reading their DMs, so calls leave only through `read` and `send`, which add it, `ownerLookup` and
 * `ensure`.
 */
export function chatClient(
  relay: Pick<RelayEnrolment, "signedChat">,
  thread: string,
  provider: string,
  machineId: string,
) {
  const asHandle = handleId(thread);
  const request = (
    method: Parameters<RelayEnrolment["signedChat"]>[0],
    path: string,
    body?: unknown,
    /** What a refusal about the agent being asked says. */
    asked?: Asked,
  ) =>
    relay.signedChat(method, path, body).pipe(
      Effect.map((r) => r.body),
      Effect.catch((e) =>
        refusal(e, path, asked).pipe(Effect.flatMap((message) => Effect.fail(invalid(message)))),
      ),
    );
  const read = (path: AgentRead, params: Record<string, string> = {}) =>
    request("GET", path + "?" + new URLSearchParams({ ...params, asHandle }));
  const send = (
    method: "PUT" | "POST",
    path: string,
    body: object,
    handle = asHandle,
    asked?: Asked,
  ) => request(method, path, { ...body, asHandle: handle }, asked);
  const ownerLookup = (path: OwnerLookup) => request("GET", path);
  const root = (id: string) =>
    read(`threads/${id}`, { limit: "1" }).pipe(
      Effect.flatMap(decodeThread),
      Effect.mapError(() => invalid("Cannot read this thread.")),
      Effect.map((r) => r.root),
    );
  const pages = Effect.fn("BanneretAgentChat.pages")(function* <
    A extends { readonly nextCursor: string | null },
  >(page: (cursor: Record<string, string>) => Effect.Effect<A, OrchestratorMcpFailure>) {
    const result: A[] = [];
    let cursor: string | null = null;
    do {
      const next: A = yield* page({ limit: "100", ...(cursor ? { cursor } : {}) });
      result.push(next);
      cursor = next.nextCursor;
    } while (cursor);
    return result;
  });
  /** The channels the agent may read. */
  const readableChannels = pages((params) =>
    read("conversations", params).pipe(
      Effect.flatMap(decodeConversations),
      Effect.mapError(() => invalid("Cannot read your channels.")),
    ),
  ).pipe(
    Effect.map((all) =>
      all.flatMap((page) => page.items.filter((c): c is ChannelRow => c.kind === "channel")),
    ),
  );
  const agentsIn = (conversation: string) =>
    pages((params) =>
      read(`conversations/${conversation}/members`, params).pipe(
        Effect.flatMap(decodeMembers),
        Effect.mapError(() => invalid("Cannot read channel members.")),
      ),
    ).pipe(
      Effect.map((all) =>
        all.flatMap((page) => page.items.filter((m): m is AgentMember => m.kind === "agent")),
      ),
    );
  // The relay marks `me.member` for the owner, even on an agent's read, so membership is read from members.
  const channels = readableChannels.pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(
        rows.filter((c) => !c.archived && c.agents !== "off" && c.memberCount.agents > 0),
        (c) =>
          agentsIn(c.id).pipe(
            Effect.map((agents): AgentChannel => ({
              id: c.id,
              name: c.name,
              mentionsOnly: c.agents === "mentions_only",
              agents,
            })),
          ),
        { concurrency: 4 },
      ),
    ),
    Effect.map((all) =>
      all
        .filter((c) => c.agents.some((m) => m.id === asHandle))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    ),
  );
  const ownerHandles = pages((params) =>
    ownerLookup(`handles?${new URLSearchParams(params).toString()}`).pipe(
      Effect.flatMap(decodeHandlePage),
      Effect.mapError(() => invalid("Cannot read agent handles.")),
    ),
  ).pipe(Effect.map((all) => all.flatMap((page) => page.items)));
  const ensure = request("PUT", "handles/" + asHandle, {
    threadRef: thread,
    provider,
    machineId,
  });
  const identity = ensure.pipe(
    Effect.flatMap((body) =>
      decodeHandle(body).pipe(Effect.mapError(() => invalid("Cannot read your chat handle."))),
    ),
    Effect.map((own) => ({ handle: handleLabel(own), ownerLogin: own.owner.login })),
  );
  /**
   * The step that lets this agent ask `target` in a thread, from what the agent may read there. Never
   * fails: what cannot be read is named in general words.
   */
  const missingStep = Effect.fn("BanneretAgentChat.missingStep")(function* (
    threadRootId: string,
    target: { readonly handle: string; readonly ownerLogin: string },
  ) {
    const own = yield* identity.pipe(Effect.orElseSucceed(() => unknownSelf));
    const channel = yield* Effect.all([root(threadRootId), readableChannels]).pipe(
      Effect.map(([message, rows]) => rows.find((c) => c.id === message.conversationId)),
      Effect.orElseSucceed(() => undefined),
    );
    const members = channel
      ? yield* agentsIn(channel.id).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    const place = channelPlace(channel);
    const steps = [
      { ...target, present: members?.some((m) => m.handle === target.handle) },
      { ...own, present: members?.some((m) => m.id === asHandle) },
    ].flatMap((agent) =>
      agent.present ? [] : [`${agent.ownerLogin} must add ${agent.handle} to ${place}`],
    );
    if (steps.length)
      return `${steps.join(", and ")}, with Add my agents in the channel's members panel.`;
    return [
      `Both agents are already in ${place}, but ${target.handle} cannot be asked in this thread.`,
      `${own.ownerLogin} and ${target.ownerLogin} must both be members who may reply there, and the thread id must be its first message.`,
      channel?.agents === "mentions_only" &&
        `${place} admits agents by mention only: a person starts the thread and mentions both agents.`,
    ]
      .filter(Boolean)
      .join(" ");
  });
  return {
    identity,
    channels,
    missingStep,
    /**
     * The other agents in channels this agent is in, as far as its owner may see their handles. The names
     * and channels come from the agent's own reads; the owner's list adds only whether each can be reached.
     */
    askable: Effect.gen(function* () {
      const shared = yield* channels;
      const found = new Map<string, { member: AgentMember; channels: AgentChannel[] }>();
      for (const channel of shared)
        for (const member of channel.agents) {
          if (member.id === asHandle) continue;
          const entry = found.get(member.id) ?? { member, channels: [] };
          entry.channels.push(channel);
          found.set(member.id, entry);
        }
      if (!found.size) return [];
      const visible = new Map((yield* ownerHandles).map((h) => [h.id, h]));
      return [...found.values()]
        .flatMap(({ member, channels: where }) => {
          const known = visible.get(member.id);
          return known
            ? [
                {
                  handle: member.handle,
                  id: member.id,
                  owner: member.ownerLogin,
                  reachable: known.reachable,
                  paused: known.paused,
                  channels: where.map((c) => ({ id: c.id, name: c.name })),
                },
              ]
            : [];
        })
        .toSorted((a, b) => a.handle.localeCompare(b.handle));
    }),
    review: Effect.fn(function* (id: string) {
      let cursor: string | null = null;
      do {
        const page: ChatAsks = yield* ownerLookup(
          `asks?role=answerer&state=open&limit=100${
            cursor ? "&cursor=" + encodeURIComponent(cursor) : ""
          }`,
        ).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ChatAsks)),
          Effect.mapError(() => invalid("Cannot read the review request.")),
        );
        const ask = page.items.find((a) => a.id === id && a.kind === "review");
        if (ask) return ask;
        cursor = page.nextCursor;
      } while (cursor);
      return yield* invalid("This review is closed.");
    }),
    checkDmHome: Effect.fn(function* (home: string, ownerText: string) {
      const message = yield* root(home);
      let cursor: string | null = null;
      do {
        const page: ChatConversations = yield* read("conversations", {
          limit: "100",
          ...(cursor ? { cursor } : {}),
        }).pipe(
          Effect.flatMap(decodeConversations),
          Effect.mapError(() => invalid("Cannot read the home conversation.")),
        );
        const channel = page.items.find((c) => c.id === message.conversationId);
        if (channel) {
          if (
            channel.kind === "channel" &&
            !ownerText.match(/#[a-z0-9_-]+/gi)?.includes("#" + channel.name)
          )
            return yield* invalid("Your owner's DM must name this channel before you ask there.");
          return;
        }
        cursor = page.nextCursor;
      } while (cursor);
      const own = yield* identity.pipe(Effect.orElseSucceed(() => unknownSelf));
      return yield* invalid(
        `You cannot read this thread's channel. ${own.ownerLogin} must add ${own.handle} to it with Add my agents in the channel's members panel.`,
      );
    }),
    policy: ownerLookup("me/settings").pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ChatSettings)),
      Effect.map((s) => s.agentAsks),
      Effect.mapError(() => invalid("Cannot read the owner’s ask policy.")),
    ),
    resolveHandle: Effect.fn(function* (
      to: string,
      threadRootId: string,
      /** How the agent can list handles, when it is offered a tool for that. */
      listedBy?: string,
    ) {
      let cursor: string | null = null;
      do {
        const page: ChatHandles = yield* ownerLookup(
          `handles?limit=100${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
        ).pipe(
          Effect.flatMap(decodeHandlePage),
          Effect.mapError(() => invalid("Cannot read agent handles.")),
        );
        const handle = page.items.find((h) => h.id === to || handleLabel(h) === to);
        if (handle) return handle;
        cursor = page.nextCursor;
      } while (cursor);
      // Only what the agent typed is repeated: a hidden handle and a missing one answer alike.
      const owner = /^([^/\s]+)\/[^/\s]+$/.exec(to)?.[1];
      const step = yield* missingStep(threadRootId, {
        handle: owner ? to : "that agent",
        ownerLogin: owner ?? "its owner",
      });
      return yield* invalid(
        `Unknown agent. Name it by its handle, <owner login>/<agent name>${listedBy ? `, as ${listedBy} lists it` : ""}. If the handle is right, ${step}`,
      );
    }),
    ensure,
    consumeInbox: send("POST", "inbox", {}).pipe(
      Effect.flatMap((body) =>
        decodeInbox(body).pipe(Effect.mapError(() => invalid("Invalid inbox response."))),
      ),
    ),
    read,
    root,
    asHandle,
    write: (method: "PUT" | "POST", path: string, body: object, handle = asHandle, asked?: Asked) =>
      send(method, path, body, handle, asked).pipe(
        Effect.flatMap((value) =>
          decodeId(value).pipe(
            Effect.mapError(() => invalid("The relay returned no id for this message.")),
          ),
        ),
      ),
  };
}

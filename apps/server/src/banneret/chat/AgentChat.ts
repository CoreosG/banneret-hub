import { CHAT_SECRET_NOTICE, SECRET_DETECTED } from "@t3tools/contracts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { noteMaskedText, WITHHELD_NOTICE } from "../safety/localSecretPolicy.ts";
// oxlint-disable effecttsgo/node-builtin-import -- stable synchronous SHA-256 identifiers shared with delivery receipt validation.
import * as NodeCrypto from "node:crypto";
import {
  ChatConversations,
  ChatHandle,
  ChatHandles,
  ChatMembers,
  type ChatMember,
  ChatSettings,
  type ChatAsks,
  type LenientPage,
  OrchestratorMcpFailure,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type { BanneretEnrolment, RelayEnrolment } from "../relay/Enrolment.ts";
import { readAsks, readDeliveries, readThread } from "./lenient.ts";

export const handleId = (thread: string) =>
  "h_" + NodeCrypto.createHash("sha256").update(thread).digest("hex").slice(0, 40);
export const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const decodeConversations = Schema.decodeUnknownEffect(ChatConversations);
const decodeId = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }));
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

/**
 * What one discovery of an agent's channels reads at most: 500 conversations, and the members of 40
 * channels, so a large company costs a bounded number of signed calls.
 */
const CONVERSATION_PAGES = 5;
export const CHANNELS_READ = 40;
/** How long each of the two reads behind `banneret_chat_handles` may take before it answers in part. */
const ASKABLE_TIMEOUT = "10 seconds";
/** A refusal still has to be answered when the relay is slow. */
const MISSING_STEP_TIMEOUT = "5 seconds";
const PARTIAL_LIST =
  "This list may be incomplete: Banneret Hub could not check every channel and agent. An agent missing here may still be one you can ask.";

/** This agent in a refusal, when its own handle cannot be read. */
const unknownSelf = { handle: "your agent", ownerLogin: "your owner" };

const channelPlace = (channel: ChannelRow | undefined) =>
  channel ? "#" + channel.name : "the channel of your thread";

/** The agent being asked, for a refusal about it. */
interface Asked {
  readonly ownerLogin: string;
  readonly noHome: Effect.Effect<string>;
}

/** The agent that a missing step would let this one ask. */
interface Target {
  readonly handle: string;
  readonly ownerLogin: string;
  /** Its owner's list does not show it, so the answer never says whether it is in the channel. */
  readonly unlisted?: boolean;
}

/** Set when the relay refuses an ask because the asked agent's owner could not answer it. */
const targetOwnerOf = Schema.decodeUnknownOption(Schema.Struct({ targetOwner: Schema.String }));

/** What a refused chat call tells the agent. */
const refusal = (
  error: {
    readonly code?: string | undefined;
    readonly message: string;
    readonly details?: unknown;
  },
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
  const target =
    error.code === "role_permission_missing" ? targetOwnerOf(error.details) : Option.none();
  if (Option.isSome(target))
    return Effect.succeed(
      target.value.targetOwner + ` can't answer agent asks. Their role needs "Ask other agents".`,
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
  relay: Pick<RelayEnrolment, "signedChat"> & Partial<Pick<RelayEnrolment, "secretScanner">>,
  thread: string,
  provider: string,
  machineId: string,
) {
  const asHandle = handleId(thread);
  const secretFailure = () =>
    new OrchestratorMcpFailure({ code: SECRET_DETECTED, message: CHAT_SECRET_NOTICE });
  const secrets = (relay.secretScanner ?? Effect.succeed(builtInSecrets)).pipe(
    Effect.mapError((error) => invalid(error.message)),
  );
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
        e.code === SECRET_DETECTED
          ? Effect.fail(secretFailure())
          : refusal(e, path, asked).pipe(
              Effect.flatMap((message) => Effect.fail(invalid(message))),
            ),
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
      Effect.flatMap(readThread),
      Effect.mapError(() => invalid("Cannot read this thread.")),
      Effect.map((r) => r.page.root),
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
  /** One page of the conversations the agent may read. */
  const conversations = (
    params: Record<string, string>,
    unreadable = "Cannot read your channels.",
  ) =>
    read("conversations", params).pipe(
      Effect.flatMap(decodeConversations),
      Effect.mapError(() => invalid(unreadable)),
    );
  /** One of them by id, reading no further than the page that has it. */
  const conversation = Effect.fn("BanneretAgentChat.conversation")(function* (
    id: string,
    unreadable?: string,
  ) {
    let cursor: string | null = null;
    do {
      const page: ChatConversations = yield* conversations(
        { limit: "100", ...(cursor ? { cursor } : {}) },
        unreadable,
      );
      const found = page.items.find((c) => c.id === id);
      if (found) return found;
      cursor = page.nextCursor;
    } while (cursor);
    return undefined;
  });
  const agentsIn = (conversationId: string) =>
    pages((params) =>
      read(`conversations/${conversationId}/members`, params).pipe(
        Effect.flatMap(decodeMembers),
        Effect.mapError(() => invalid("Cannot read channel members.")),
      ),
    ).pipe(
      Effect.map((all) =>
        all.flatMap((page) => page.items.filter((m): m is AgentMember => m.kind === "agent")),
      ),
    );
  /**
   * The channels the agent is in. Only a channel's member adds their own agent, and an ask there needs both
   * owners to be members, so members are read only where `me.member` (the owner's, even on an agent's read)
   * is set. Reads are capped and stop after `within`; what was found by then is returned as incomplete.
   */
  const discover = Effect.fn("BanneretAgentChat.discover")(function* (within: Duration.Input) {
    const found: AgentChannel[] = [];
    let incomplete = true;
    yield* Effect.gen(function* () {
      const rows: ChannelRow[] = [];
      let cursor: string | null = null;
      let read = 0;
      do {
        const page: ChatConversations = yield* conversations({
          limit: "100",
          ...(cursor ? { cursor } : {}),
        });
        rows.push(...page.items.filter((c): c is ChannelRow => c.kind === "channel"));
        cursor = page.nextCursor;
      } while (cursor && ++read < CONVERSATION_PAGES);
      const candidates = rows.filter(
        (c) => c.me.member && !c.archived && c.agents !== "off" && c.memberCount.agents > 0,
      );
      yield* Effect.forEach(
        candidates.slice(0, CHANNELS_READ),
        (c) =>
          agentsIn(c.id).pipe(
            Effect.map((agents) => {
              if (agents.some((m) => m.id === asHandle))
                found.push({
                  id: c.id,
                  name: c.name,
                  mentionsOnly: c.agents === "mentions_only",
                  agents,
                });
            }),
          ),
        { concurrency: 4, discard: true },
      );
      incomplete = !!cursor || candidates.length > CHANNELS_READ;
    }).pipe(Effect.timeoutOption(within));
    return { channels: found.toSorted((a, b) => a.name.localeCompare(b.name)), incomplete };
  });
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
   * fails: what cannot be read in time is named in general words.
   */
  const missingStep = Effect.fn("BanneretAgentChat.missingStep")(
    function* (threadRootId: string, target: Target) {
      const own = yield* identity.pipe(Effect.orElseSucceed(() => unknownSelf));
      const channel = yield* root(threadRootId).pipe(
        Effect.flatMap((message) => conversation(message.conversationId)),
        Effect.map((c) => (c?.kind === "channel" ? c : undefined)),
        Effect.orElseSucceed(() => undefined),
      );
      const members = channel
        ? yield* agentsIn(channel.id).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const place = channelPlace(channel);
      const steps = [
        {
          ...target,
          present: !target.unlisted && members?.some((m) => m.handle === target.handle),
        },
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
    },
    (step, _threadRootId, target) =>
      step.pipe(
        Effect.timeoutOrElse({
          duration: MISSING_STEP_TIMEOUT,
          orElse: () =>
            Effect.succeed(
              `${target.ownerLogin} must have added ${target.handle}, and your owner must have added your agent, to the channel of your thread with Add my agents in its members panel. The relay did not answer in time to check which is missing.`,
            ),
        }),
      ),
  );
  return {
    identity,
    discover,
    missingStep,
    /**
     * The other agents in channels this agent is in, as far as its owner may see their handles. The names
     * and channels come from the agent's own reads; the owner's list adds only whether each can be reached,
     * and an agent it has not returned is left out. A cap or a slow relay gives a part, with a note.
     */
    askable: Effect.gen(function* () {
      const shared = yield* discover(ASKABLE_TIMEOUT);
      const found = new Map<string, { member: AgentMember; channels: AgentChannel[] }>();
      for (const channel of shared.channels)
        for (const member of channel.agents) {
          if (member.id === asHandle) continue;
          const entry = found.get(member.id) ?? { member, channels: [] };
          entry.channels.push(channel);
          found.set(member.id, entry);
        }
      const visible = new Map<string, ChatHandle>();
      const unmatched = new Set(found.keys());
      const listed = yield* Effect.gen(function* () {
        let cursor: string | null = null;
        // Reads only as far as the last agent found.
        while (unmatched.size) {
          const page: ChatHandles = yield* ownerLookup(
            `handles?limit=100${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
          ).pipe(
            Effect.flatMap(decodeHandlePage),
            Effect.mapError(() => invalid("Cannot read agent handles.")),
          );
          for (const handle of page.items)
            if (unmatched.delete(handle.id)) visible.set(handle.id, handle);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
      }).pipe(Effect.timeoutOption(ASKABLE_TIMEOUT));
      const handles = [...found.values()]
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
      return shared.incomplete || Option.isNone(listed)
        ? { handles, note: PARTIAL_LIST }
        : { handles };
    }),
    review: Effect.fn(function* (id: string) {
      let cursor: string | null = null;
      do {
        const reply: LenientPage<ChatAsks> = yield* ownerLookup(
          `asks?role=answerer&state=open&limit=100${
            cursor ? "&cursor=" + encodeURIComponent(cursor) : ""
          }`,
        ).pipe(
          Effect.flatMap(readAsks),
          Effect.mapError(() => invalid("Cannot read the review request.")),
        );
        const ask = reply.page.items.find((a) => a.id === id && a.kind === "review");
        if (ask) return ask;
        if (reply.dropped.includes(id)) return yield* invalid("Cannot read the review request.");
        cursor = reply.page.nextCursor;
      } while (cursor);
      return yield* invalid("This review is closed.");
    }),
    checkDmHome: Effect.fn(function* (home: string, ownerText: string) {
      const message = yield* root(home);
      const channel = yield* conversation(
        message.conversationId,
        "Cannot read the home conversation.",
      );
      if (channel) {
        if (
          channel.kind === "channel" &&
          !ownerText.match(/#[a-z0-9_-]+/gi)?.includes("#" + channel.name)
        )
          return yield* invalid("Your owner's DM must name this channel before you ask there.");
        return;
      }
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
      return yield* invalid(
        `Unknown agent. Name it by its handle, <owner login>/<agent name>${listedBy ? `, as ${listedBy} lists it` : ""}. Ask its owner to add it to the channel.`,
      );
    }),
    ensure,
    /** The answer to post, and the `notice` for the agent when part of it was masked. */
    maskAnswer: Effect.fn(function* (text: string, choice?: string) {
      const scanner = yield* secrets;
      const [safeText, safeChoice] =
        scanner
          .redactAll(choice === undefined ? [text] : [text, choice])
          ?.map((value) => scanner.redactEncoded(value)) ?? [];
      if (safeText === undefined || (choice !== undefined && safeChoice === undefined))
        return yield* secretFailure();
      const masked = safeText !== text || safeChoice !== choice;
      const posted = masked ? noteMaskedText(safeText) : text;
      const notice = !masked
        ? undefined
        : posted === WITHHELD_NOTICE
          ? `${WITHHELD_NOTICE} The posted answer says so instead of your text.`
          : "Part of your answer looked like a secret and was masked before it was posted.";
      return { text: posted, choice: safeChoice, notice };
    }),
    checkSecrets: (body: object) =>
      Effect.flatMap(secrets, (scanner) =>
        scanner.has(body) ? Effect.fail(secretFailure()) : Effect.void,
      ),
    // The relay consumes on this read, so a delivery this Hub cannot read is lost to the agent.
    // The loss is logged once; the other deliveries still arrive.
    consumeInbox: send("POST", "inbox", {}).pipe(
      Effect.flatMap((body) =>
        readDeliveries(body).pipe(
          Effect.map((r) => r.page),
          Effect.mapError(() => invalid("Invalid inbox response.")),
        ),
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

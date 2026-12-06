// Banneret Hub: the private brief an owner gives an agent subscribed to a channel's agent lane. It is
// stored here, on the owner's machine, under the relay, conversation and handle it was written for, and is
// put in front of each delivery that wakes that agent from that lane. It is never sent to the relay.
import {
  BANNERET_LANE_WS_METHODS,
  BanneretLaneError,
  type BanneretLaneBriefSetInput,
  type BanneretLaneDraftInput,
  type BanneretLaneBriefsInput,
  type ChannelAction,
  type ChannelResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { makeThreadRelayResolvers } from "../agents/AgentRelays.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { handleId } from "./AgentChat.ts";
import { makeRecipes } from "./Recipes.ts";
import { draftLimit, draftWithOrchestrator, laneDraftUnavailable } from "./LaneDraft.ts";

interface Row {
  readonly conversation_id: string;
  readonly handle_id: string;
  readonly brief: string;
}

export const makeLaneBriefs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_lane_briefs (
    origin TEXT NOT NULL, conversation_id TEXT NOT NULL, handle_id TEXT NOT NULL, brief TEXT NOT NULL,
    PRIMARY KEY (origin, conversation_id, handle_id)
  )`.pipe(Effect.orDie);
  return {
    list: (origin: string) =>
      sql<Row>`SELECT conversation_id, handle_id, brief FROM banneret_lane_briefs WHERE origin = ${origin}`.pipe(
        Effect.orDie,
        Effect.map((rows) =>
          rows.map((r) => ({
            conversationId: r.conversation_id,
            handleId: r.handle_id,
            brief: r.brief,
          })),
        ),
      ),
    get: (origin: string, conversationId: string, handleId: string) =>
      sql<Row>`SELECT conversation_id, handle_id, brief FROM banneret_lane_briefs
        WHERE origin = ${origin} AND conversation_id = ${conversationId} AND handle_id = ${handleId}`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]?.brief),
      ),
    set: (origin: string, conversationId: string, handleId: string, brief: string) =>
      (brief === ""
        ? sql`DELETE FROM banneret_lane_briefs
            WHERE origin = ${origin} AND conversation_id = ${conversationId} AND handle_id = ${handleId}`
        : sql`INSERT OR REPLACE INTO banneret_lane_briefs (origin, conversation_id, handle_id, brief)
            VALUES (${origin}, ${conversationId}, ${handleId}, ${brief})`
      ).pipe(Effect.orDie, Effect.asVoid),
  };
});

/** What the lane's server-side checks need to know. */
export interface LaneAccess {
  /** The relay offers the agent lane right now (its chat flag `agent_lane`). */
  readonly offered: (relayOrigin: string) => Effect.Effect<boolean>;
  /** The agent is a thread on this machine that works in that relay's workspace now. */
  readonly localAgent: (relayOrigin: string, handle: string) => Effect.Effect<boolean>;
}

export const makeLaneAccess = Effect.gen(function* () {
  // Optional services: a server built without them answers that no agent is local, so nothing is subscribed.
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const relays = Option.isSome(identity)
    ? Option.some(
        yield* makeThreadRelayResolvers.pipe(
          Effect.provideService(ServerEnvironmentIdentity, identity.value),
        ),
      )
    : Option.none();
  const feed = yield* BanneretRelayFeed;
  const recipes = yield* makeRecipes;
  // The server provides both; a build without them would refuse every subscription, so say so.
  if (Option.isNone(threads) || Option.isNone(relays))
    yield* Effect.logWarning("Agent lane: no thread store here, so no agent can be subscribed");
  return {
    offered: feed.agentLane,
    localAgent: Effect.fn("BanneretLane.localAgent")(
      function* (relayOrigin: string, handle: string) {
        // A recipe is saved on this machine for this workspace's relay: it is here by being saved.
      if ((yield* recipes.byHandle(relayOrigin, handle)) !== undefined) return true;
      if (Option.isNone(threads) || Option.isNone(relays)) return false;
        const snapshot = yield* threads.value.getShellSnapshot({ location: "active" });
        const thread = snapshot.threads.find(
          (t) => handleId(t.id) === handle && !t.archivedAt && !t.deletedAt,
        );
        // Where the thread works now, not where it was registered.
        return (
          thread !== undefined && (yield* relays.value.workspaceRelay(thread.id)) === relayOrigin
        );
      },
      Effect.orElseSucceed(() => false),
    ),
  } satisfies LaneAccess;
});

/** Only a person reads or writes a brief, judged from what the server set when it issued the session. */
export const laneBriefRpcHandlers = Effect.fn("BanneretLane.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
  access: LaneAccess,
  draft = draftWithOrchestrator,
) {
  const briefs = yield* makeLaneBriefs;
  const enrolment = yield* BanneretEnrolment;
  const person = Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(
          new BanneretLaneError({
            code: "not_person",
            message: "Only a person can read or write a brief, from the Hub.",
          }),
        ),
  );
  // Without the relay's flag the lane does not exist: no brief is read, kept or written.
  const offered = (relayOrigin: string) =>
    Effect.flatMap(access.offered(relayOrigin), (on) =>
      on
        ? Effect.void
        : Effect.fail(
            new BanneretLaneError({
              code: "lane_unavailable",
              message: "The agent lane is unavailable on this relay.",
            }),
          ),
    );
  return {
    [BANNERET_LANE_WS_METHODS.briefs]: ({ relayOrigin }: BanneretLaneBriefsInput) =>
      person.pipe(Effect.andThen(offered(relayOrigin)), Effect.andThen(briefs.list(relayOrigin))),
    [BANNERET_LANE_WS_METHODS.draft]: Effect.fn("BanneretLane.draft")(function* (
      input: BanneretLaneDraftInput,
    ) {
      yield* person;
      yield* offered(input.relayOrigin);
      if (!(yield* access.localAgent(input.relayOrigin, input.handleId)))
        return yield* new BanneretLaneError({
          code: "not_local",
          message: "Only an agent on this machine, in this workspace, can get a draft here.",
        });
      const relay = yield* enrolment.relay(input.relayOrigin);
      if (!relay)
        return yield* new BanneretLaneError({
          code: "not_enrolled",
          message: "This machine is not enrolled with that relay.",
        });
      const secret = new BanneretLaneError({
        code: "secret",
        message: "The draft could not pass the secret check.",
      });
      const scan = yield* relay.secretScanner.pipe(Effect.mapError(() => secret));
      const words = input.words.trim();
      if (!words) return yield* laneDraftUnavailable("Enter a few words to draft from.");
      if (scan.has({ text: words })) return yield* secret;

      const text = yield* draft({ ...input, words });
      if (!text || text.length > draftLimit(input.field))
        return yield* laneDraftUnavailable("The draft did not fit. Try again.");
      if (scan.has({ text })) return yield* secret;
      yield* offered(input.relayOrigin);
      if (!(yield* access.localAgent(input.relayOrigin, input.handleId)))
        return yield* new BanneretLaneError({
          code: "not_local",
          message: "This agent is no longer on this machine in this workspace.",
        });
      return text;
    }),
    [BANNERET_LANE_WS_METHODS.setBrief]: Effect.fn("BanneretLane.setBrief")(function* (
      input: BanneretLaneBriefSetInput,
    ) {
      yield* person;
      yield* offered(input.relayOrigin);
      // A brief is for an agent of this machine in this workspace; clearing one is always allowed.
      if (input.brief !== "" && !(yield* access.localAgent(input.relayOrigin, input.handleId)))
        return yield* new BanneretLaneError({
          code: "not_local",
          message: "Only an agent on this machine, in this channel's workspace, has a brief here.",
        });
      const relay = yield* enrolment.relay(input.relayOrigin);
      if (!relay)
        return yield* new BanneretLaneError({
          code: "not_enrolled",
          message: "This machine is not enrolled with that relay.",
        });
      const scanner = yield* relay.secretScanner.pipe(
        Effect.mapError(
          () =>
            new BanneretLaneError({
              code: "secret",
              message: "The secret check is unavailable. Try again.",
            }),
        ),
      );
      if (scanner.has({ text: input.brief }))
        return yield* new BanneretLaneError({
          code: "secret",
          message: "This brief looks like it contains a secret. It was not saved.",
        });
      yield* briefs.set(input.relayOrigin, input.conversationId, input.handleId, input.brief);
    }),
  };
});

const SUBSCRIBE_NEEDS_PERSON: ChannelResult = {
  ok: false,
  message: "Only a person can subscribe an agent to an agent lane, from the Hub.",
  code: "not_person",
  definitive: true,
};

const SUBSCRIBE_NEEDS_LOCAL: ChannelResult = {
  ok: false,
  message:
    "Only an agent on this machine, in this channel's workspace, can be subscribed from here.",
  code: "not_local",
  definitive: true,
};

/**
 * Wraps the chat call so that an agent session cannot subscribe or unsubscribe an agent, and a
 * subscription is made only for an agent of this machine that works in the channel's workspace.
 */
export const guardLaneChat =
  <A extends { readonly relayOrigin: string; readonly action: ChannelAction }, E, R>(
    personSession: Effect.Effect<boolean>,
    access: LaneAccess,
    chat: (input: A) => Effect.Effect<ChannelResult, E, R>,
  ) =>
  (input: A) => {
    const { action } = input;
    if (action.kind !== "subscribeLane") return chat(input);
    return Effect.flatMap(personSession, (isPerson) =>
      !isPerson
        ? Effect.succeed(SUBSCRIBE_NEEDS_PERSON)
        : Effect.flatMap(
            // Taking a subscription off is always allowed; putting one on needs a local agent.
            action.lane.agentLane
              ? access.localAgent(input.relayOrigin, action.agent)
              : Effect.succeed(true),
            (local) => (local ? chat(input) : Effect.succeed(SUBSCRIBE_NEEDS_LOCAL)),
          ),
    );
  };

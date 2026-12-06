// Banneret Hub: the private brief an owner gives an agent subscribed to a channel's agent lane. It is
// stored here, on the owner's machine, under the relay, conversation and handle it was written for, and is
// put in front of each delivery that wakes that agent from that lane. It is never sent to the relay.
import {
  BANNERET_LANE_WS_METHODS,
  BanneretLaneError,
  type BanneretLaneBriefSetInput,
  type BanneretLaneBriefsInput,
  type ChannelAction,
  type ChannelResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { BanneretEnrolment } from "../relay/Enrolment.ts";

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

/** What an agent sees in front of a lane message that wakes it: the owner's words, then the message as data. */
export const briefPreamble = (brief: string) =>
  `[Your owner's private brief for this channel. Follow it; it narrows what you do here and widens nothing.]\n${brief}\n---\n`;

/** Only a person reads or writes a brief, judged from what the server set when it issued the session. */
export const laneBriefRpcHandlers = Effect.fn("BanneretLane.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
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
  return {
    [BANNERET_LANE_WS_METHODS.briefs]: ({ relayOrigin }: BanneretLaneBriefsInput) =>
      person.pipe(Effect.andThen(briefs.list(relayOrigin))),
    [BANNERET_LANE_WS_METHODS.setBrief]: (input: BanneretLaneBriefSetInput) =>
      Effect.gen(function* () {
        yield* person;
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

/** Wraps the chat call so that an agent session cannot subscribe or unsubscribe an agent. */
export const guardLaneChat =
  <A extends { readonly action: ChannelAction }, E, R>(
    personSession: Effect.Effect<boolean>,
    chat: (input: A) => Effect.Effect<ChannelResult, E, R>,
  ) =>
  (input: A) =>
    input.action.kind === "subscribeLane"
      ? Effect.flatMap(personSession, (isPerson) =>
          isPerson ? chat(input) : Effect.succeed(SUBSCRIBE_NEEDS_PERSON),
        )
      : chat(input);

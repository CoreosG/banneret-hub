import {
  callChannel,
  CHAT_SEARCH_TOO_LONG,
  ChatSettings,
  chatSearchFits,
  type ChannelAction,
  type ChannelResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RelayCallError } from "./RelayClient.ts";
import type { RelayEnrolment } from "./Enrolment.ts";
import { readChanges } from "../chat/lenient.ts";

export const chatUnavailable: ChannelResult = {
  ok: false,
  message: "Company chat is unavailable.",
};

const decodeSettings = Schema.decodeUnknownEffect(ChatSettings);
const invalidSettings = () =>
  new RelayCallError({
    status: 0,
    code: "bad_response",
    message: "The relay returned invalid chat settings.",
    retryable: true,
  });

export function channelAction(
  call: RelayEnrolment["signedChat"],
  action: ChannelAction,
  pauseSupport: Effect.Effect<boolean, RelayCallError> = Effect.succeed(false),
): Effect.Effect<ChannelResult> {
  // Never sent: the relay refuses it with the same code.
  if (action.kind === "search" && !chatSearchFits(action.query))
    return Effect.succeed({
      ok: false,
      message: CHAT_SEARCH_TOO_LONG,
      code: "search_query_too_long",
    });
  const request =
    action.kind === "setDmSettings"
      ? Effect.flatMap(pauseSupport, (supported) => {
          const { agentsPaused: _agentsPaused, ...preferences } = action.settings;
          return supported
            ? call("PATCH", "me/settings", preferences)
            : call("GET", "me/settings").pipe(
                Effect.flatMap(({ body }) =>
                  decodeSettings(body).pipe(Effect.mapError(invalidSettings)),
                ),
                Effect.flatMap((current) =>
                  call("PUT", "me/settings", {
                    ...preferences,
                    agentsPaused: current.agentsPaused,
                  }),
                ),
              );
        })
      : callChannel(action, call);
  return request.pipe(
    Effect.match({
      onSuccess: (r) => ({ ok: true as const, value: r.body }),
      onFailure: (e) => ({ ok: false as const, message: e.message, code: e.code }),
    }),
  );
}

// State (in memory) | Event | Transition
// Off | join or restart | drain from zero. Any | leave | clear cursor and turn off.
// Following | contiguous inline change | advance. Gap, hint, reset or reconnect | drain from cursor.
// Draining | success or pruning | publish watermark and reload views. Failure | reconnect and retry.
export const catchUpChat = Effect.fn("ChatSync.catchUp")(function* (
  relay: RelayEnrolment,
  after: number,
) {
  for (;;) {
    const reply = yield* relay.signedGet("/relay/v1/chat/changes?limit=100&after=" + after);
    // A change this Hub cannot read is skipped, and its sequence number still advances the watermark.
    const { page, received } = yield* readChanges(reply.body).pipe(
      Effect.mapError(
        () =>
          new RelayCallError({
            status: 0,
            code: "bad_response",
            retryable: true,
            message: "Invalid chat changes.",
          }),
      ),
    );
    if (page.resync || received < 100 || page.nextSeq <= after) return page.nextSeq;
    after = page.nextSeq;
  }
});

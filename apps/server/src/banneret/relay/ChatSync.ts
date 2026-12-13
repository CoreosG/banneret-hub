import {
  AGENT_ASK_POLICY_PATCH_FLAG,
  AGENT_ASK_POLICY_UNAVAILABLE,
  CHAT_PREFERENCES_UNAVAILABLE,
  callChannel,
  CHAT_SEARCH_TOO_LONG,
  CHAT_POLICY_FLAG,
  CHAT_SECRET_NOTICE,
  SECRET_DETECTED,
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
  {
    chatFlags = [],
    pauseSupport = Effect.succeed(false),
  }: { chatFlags?: readonly string[]; pauseSupport?: Effect.Effect<boolean, RelayCallError> } = {},
): Effect.Effect<ChannelResult> {
  // Never sent: the relay refuses it with the same code.
  if (action.kind === "search" && !chatSearchFits(action.query))
    return Effect.succeed({
      ok: false,
      message: CHAT_SEARCH_TOO_LONG,
      code: "search_query_too_long",
    });
  // Without the relay's flag these calls have no meaning there, and the relay would refuse them.
  const usesLane =
    action.kind === "subscribeLane" ||
    action.kind === "laneView" ||
    ((action.kind === "messages" || action.kind === "around") && action.lane !== undefined) ||
    (action.kind === "post" && action.lane !== undefined);
  if (usesLane && !chatFlags.includes("agent_lane"))
    return Effect.succeed({
      ok: false,
      message: "The agent lane is unavailable on this relay.",
      code: "lane_unavailable",
    });
  return Effect.gen(function* () {
    if (action.kind === "deletion" && !chatFlags.includes(CHAT_POLICY_FLAG)) return chatUnavailable;
    const policyEditable = chatFlags.includes(AGENT_ASK_POLICY_PATCH_FLAG);
    if (action.kind === "setDmSettings" && !policyEditable) {
      if (action.settings.agentAskPolicyEdit !== undefined)
        return { ok: false as const, message: AGENT_ASK_POLICY_UNAVAILABLE };
      if (!(yield* pauseSupport))
        return {
          ok: false as const,
          message: CHAT_PREFERENCES_UNAVAILABLE,
          code: "pause_unsupported",
        };
    }
    const reply = yield* callChannel(action, call);
    if (action.kind === "dmSettings") {
      const settings = yield* decodeSettings(reply.body).pipe(Effect.mapError(invalidSettings));
      return {
        ok: true as const,
        value: { ...settings, preferencesEditable: policyEditable || (yield* pauseSupport) },
      };
    }
    return { ok: true as const, value: reply.body };
  }).pipe(
    Effect.catch((e) =>
      Effect.succeed({
        ok: false as const,
        message: e.code === SECRET_DETECTED ? CHAT_SECRET_NOTICE : e.message,
        code: e.code,
        ...(e.code !== SECRET_DETECTED &&
          !e.retryable &&
          e.status >= 400 &&
          e.status < 500 && { definitive: true as const }),
      }),
    ),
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
          // oxlint-disable-next-line t3code/require-error-cause -- Remote errors can include private URLs and response bodies.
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

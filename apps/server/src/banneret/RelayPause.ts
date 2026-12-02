import { ChatSettings, RelayPauseState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";

export type PauseRelay = Pick<RelayEnrolment, "origin" | "status" | "pauseSupport" | "signedChat">;

const badResponse = () =>
  new RelayCallError({
    status: 0,
    code: "bad_response",
    message: "The relay returned invalid pause settings.",
    retryable: true,
  });

const decodePause = Schema.decodeUnknownEffect(RelayPauseState);
const decodeSettings = Schema.decodeUnknownEffect(ChatSettings);

export const readRelayPause = Effect.fn("BanneretPause.readRelay")(function* (
  relay: Pick<PauseRelay, "pauseSupport" | "signedChat">,
  allowMissingLegacySettings = true,
) {
  if (yield* relay.pauseSupport) {
    const reply = yield* relay.signedChat("GET", "pause");
    const state = yield* decodePause(reply.body).pipe(Effect.mapError(badResponse));
    return { ...state, supported: true as const };
  }
  const agentsPaused = yield* relay.signedChat("GET", "me/settings").pipe(
    Effect.flatMap((reply) => decodeSettings(reply.body).pipe(Effect.mapError(badResponse))),
    Effect.map((settings) => settings.agentsPaused),
    Effect.catchIf(
      (error) => allowMissingLegacySettings && error.status === 404 && error.code === "not_found",
      () => Effect.succeed(false),
    ),
  );
  return { agentsPaused, companyPaused: false, supported: false as const };
});

export const changeRelayPause = Effect.fn("BanneretPause.changeRelay")(function* (
  relay: PauseRelay,
  scope: "personal" | "company",
  paused: boolean,
) {
  if (!(yield* relay.pauseSupport))
    return yield* new RelayCallError({
      status: 0,
      code: "pause_unsupported",
      message: "This company's relay doesn't support pause yet",
      retryable: false,
    });
  yield* relay.signedChat("PUT", "pause/" + scope, { paused });
});

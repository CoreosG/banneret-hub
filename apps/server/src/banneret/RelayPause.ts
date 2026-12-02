import { ChatSettings, ChatSettingsView, type ChatSettingsPatch } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";

const decode = Schema.decodeUnknownEffect(ChatSettingsView);
const encode = Schema.encodeSync(ChatSettings);

export const readRelayPause = Effect.fn("BanneretPause.readRelay")(function* (
  relay: Pick<RelayEnrolment, "signedChat">,
) {
  const reply = yield* relay.signedChat("GET", "me/settings");
  return yield* decode(reply.body).pipe(
    Effect.mapError(
      () =>
        new RelayCallError({
          status: 0,
          code: "bad_response",
          message: "The relay returned invalid pause settings.",
          retryable: true,
        }),
    ),
  );
});

export const patchRelaySettings = Effect.fn("BanneretPause.patchRelaySettings")(function* (
  relay: Pick<RelayEnrolment, "signedChat">,
  patch: ChatSettingsPatch,
) {
  const settings = yield* readRelayPause(relay);
  if (settings.companyPaused !== undefined)
    return yield* relay.signedChat("PATCH", "me/settings", patch);

  return yield* relay.signedChat("PUT", "me/settings", encode({ ...settings, ...patch }));
});

export const changeCompanyPause = Effect.fn("BanneretPause.changeCompany")(function* (
  relay: RelayEnrolment,
  paused: boolean,
) {
  // The relay checks the current role on every write.
  yield* relay.signedChat("PUT", "agents/pause", { paused });
});

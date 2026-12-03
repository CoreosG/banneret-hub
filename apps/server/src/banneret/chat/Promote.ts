import { RelayCallError, secretRefusal } from "../relay/RelayClient.ts";
import { ChatPromotion, type ChannelAction, type ChannelResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import {
  asSignedIn,
  type FindTracker,
  isNamedHost,
  isRepositoryPath,
  TrackerSignInError,
} from "../trackers.ts";

const isSignInError = Schema.is(TrackerSignInError);
const isRelayCallError = Schema.is(RelayCallError);
const decode = Schema.decodeUnknownEffect(ChatPromotion);
export const promote = Effect.fn("Chat.promote")(function (
  relay: Pick<RelayEnrolment, "status" | "signedChat" | "secretScanner">,
  find: FindTracker | undefined,
  action: Extract<ChannelAction, { kind: "promote" }>,
): Effect.Effect<ChannelResult> {
  return Effect.gen(function* () {
    const viewer = (yield* relay.status).me?.login;
    const driver = find?.(action.tracker);
    const name = driver?.name ?? action.tracker;
    const comment = driver?.issues?.comment;
    if (!viewer) return yield* Effect.fail("Join the company on this machine to post.");
    if (driver === undefined || !comment)
      return yield* Effect.fail(`Posting to ${name} is not supported here.`);
    if (
      !isRepositoryPath(action.scope) ||
      !/^[1-9]\d*$/.test(action.key) ||
      !isNamedHost(action.host)
    )
      return yield* Effect.fail(`Choose a ${name} issue.`);
    const draft = yield* relay
      .signedChat("POST", "messages/" + action.id + "/promote")
      .pipe(Effect.flatMap((r) => decode(r.body)));
    if (
      !/^\/channels\/[\w-]+\?(thread=[\w-]+&)?message=[\w-]+$/.test(draft.link) ||
      !/^https?:\/\//.test(action.hubOrigin)
    )
      return yield* Effect.fail("Cannot link to this message.");
    const link = yield* Effect.try({
      try: () => new URL(draft.link, action.hubOrigin).href,
      catch: () => "Cannot link to this Hub.",
    });
    const body = draft.text + "\n\n[View message in Banneret Hub](" + link + ")";
    if ((yield* relay.secretScanner).has(body)) return yield* secretRefusal();
    const issue = { cwd: "/", host: action.host, scope: action.scope, key: action.key };
    yield* asSignedIn(driver, { host: issue.host, repository: issue.scope }, (login) =>
      Effect.gen(function* () {
        if (login.toLowerCase() !== viewer.toLowerCase())
          return yield* Effect.fail(`Your ${name} login must match your company login.`);
        yield* comment({
          ...issue,
          body,
        });
      }),
    ).pipe(Effect.catchIf(isSignInError, (error) => Effect.fail(error.message)));
    return `Posted to ${name}`;
  }).pipe(
    Effect.match({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (e): ChannelResult =>
        isRelayCallError(e) &&
        (e.code === "secret_detected" || e.code === "secret_patterns_unavailable")
          ? { ok: false as const, code: e.code, message: e.message }
          : {
              ok: false as const,
              message:
                typeof e === "string"
                  ? e
                  : "Could not post to the tracker. Check the issue before trying again.",
            },
    }),
  );
});

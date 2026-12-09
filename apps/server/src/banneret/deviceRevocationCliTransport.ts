import { AuthAccessWriteScope, PersonDeviceError, type AuthSessionId } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { acquireServerOwnership } from "../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import {
  applyDeviceRevocation,
  reviewDeviceRevocation,
  type RevocationTarget,
} from "./deviceRevocation.ts";
import {
  deviceRevocationPath,
  revocationLabel,
  RevocationReply,
  terminalRevocationSubject,
} from "./deviceRevocationHttp.ts";

const refusal = (message: string) => new PersonDeviceError({ code: "unavailable", message });
const decodeReply = Schema.decodeUnknownEffect(RevocationReply);

export const revokeFromTerminal = Effect.fn("BanneretPersonDevices.revokeFromTerminal")(function* <
  E,
  R,
>(
  target: RevocationTarget,
  confirm: (
    rows: ReadonlyArray<ReturnType<typeof revocationLabel>>,
  ) => Effect.Effect<boolean, E, R>,
) {
  const { serverRuntimeStatePath } = yield* ServerConfig;
  const runtime = (yield* readLiveServerRuntimeState(serverRuntimeStatePath)).valueOrUndefined;
  const local = Effect.gen(function* () {
    const rows = (yield* reviewDeviceRevocation(target)).map(revocationLabel);
    if (rows.length === 0 || !(yield* confirm(rows))) return 0;
    // Recheck the live runtime under the ownership lock; a new server must do its own activity check.
    yield* acquireServerOwnership(serverRuntimeStatePath).pipe(Effect.provide(ProcessRunner.layer));
    return yield* applyDeviceRevocation(
      target,
      rows.map(({ sessionId }) => sessionId),
    );
  }).pipe(Effect.scoped);
  if (!runtime) return yield* local;
  const auth = yield* EnvironmentAuth;
  const run = Effect.fn("BanneretPersonDevices.requestRevocation")(
    function* (reviewed: ReadonlyArray<AuthSessionId> | undefined) {
      const session = yield* Effect.acquireRelease(
        auth.issueSession({
          scopes: [AuthAccessWriteScope],
          subject: terminalRevocationSubject,
          label: "Device revoke CLI",
          ttl: Duration.minutes(1),
        }),
        ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore),
      );
      const http = yield* HttpClient.HttpClient;
      const response = yield* http
        .execute(
          HttpClientRequest.post(new URL(deviceRevocationPath, runtime.origin)).pipe(
            HttpClientRequest.bearerToken(session.token),
            HttpClientRequest.bodyJsonUnsafe({ target, reviewed }),
          ),
        )
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
      const reply = yield* decodeReply(yield* response.json).pipe(
        Effect.mapError(() => refusal("The running Hub did not accept the device revoke command.")),
      );
      if ("error" in reply) return yield* refusal(reply.error);
      return reply;
    },
    Effect.scoped,
    Effect.timeout("15 seconds"),
    Effect.provide(FetchHttpClient.layer),
  );
  const review = yield* run(undefined);
  if (!("rows" in review))
    return yield* refusal("The running Hub did not return the pairings to review.");
  if (review.rows.length === 0 || !(yield* confirm(review.rows))) return 0;
  const result = yield* run(review.rows.map(({ sessionId }) => sessionId));
  if (!("removed" in result))
    return yield* refusal("The running Hub did not report how many pairings it revoked.");
  return result.removed;
});

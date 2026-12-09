import { AuthAccessWriteScope, AuthSessionId, PersonDeviceError } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpIncomingMessage, HttpRouter, HttpServerResponse } from "effect/http";
import { SessionStore } from "../auth/SessionStore.ts";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { applyDeviceRevocation, reviewDeviceRevocation } from "./deviceRevocation.ts";

export const deviceRevocationPath = "/api/auth/banneret-device-revocation";
export const terminalRevocationSubject = "banneret-device-revocation-terminal";
const target = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("stale") }),
  Schema.Struct({ kind: Schema.Literal("device"), fingerprint: Schema.String }),
]);
const decodeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    target,
    reviewed: Schema.optionalKey(Schema.Array(AuthSessionId)),
  }),
);
export const RevocationReply = Schema.Union([
  Schema.Struct({
    rows: Schema.Array(Schema.Struct({ sessionId: AuthSessionId, label: Schema.String })),
  }),
  Schema.Struct({ removed: Schema.Int }),
  Schema.Struct({ error: Schema.String }),
]);
const isRefusal = Schema.is(PersonDeviceError);

export const deviceRevocationRoute = HttpRouter.add("POST", deviceRevocationPath, (request) =>
  Effect.gen(function* () {
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const auth = yield* EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (
      session._tag !== "Some" ||
      session.value.subject !== terminalRevocationSubject ||
      !session.value.scopes.includes(AuthAccessWriteScope)
    )
      return HttpServerResponse.empty({ status: 403 });
    const body = decodeRequest(
      yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
      ),
    ).valueOrUndefined;
    if (!body) return HttpServerResponse.empty({ status: 400 });
    const store = (yield* Effect.serviceOption(SessionStore)).valueOrUndefined;
    if (!store) return HttpServerResponse.empty({ status: 503 });
    const reply =
      body.reviewed === undefined
        ? {
            rows: (yield* reviewDeviceRevocation(body.target).pipe(
              Effect.provideService(SessionStore, store),
            )).map(revocationLabel),
          }
        : {
            removed: yield* applyDeviceRevocation(body.target, body.reviewed).pipe(
              Effect.provideService(EnvironmentAuth, auth),
              Effect.provideService(SessionStore, store),
            ),
          };
    return HttpServerResponse.jsonUnsafe(reply, { headers: { "cache-control": "no-store" } });
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: isRefusal(cause) ? cause.message : "Could not manage device revocation." },
          { status: 400 },
        ),
      ),
    ),
  ),
);

export const revocationLabel = ({
  sessionId,
  client,
}: Effect.Success<ReturnType<typeof reviewDeviceRevocation>>[number]) => ({
  sessionId,
  label: client.label ?? client.browser ?? "this paired device",
});

// RPC clients for the three kinds of session a Hub sees: the person's own, a CLI-issued session (a bot, whatever
// scopes it holds) and a paired device nobody confirmed yet. Only the first counts as the person.
import { EnvironmentHttpApi, ORCHESTRATION_PROTOCOL_VERSION, WsRpcGroup } from "@t3tools/contracts";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  Cookies,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { makeState } from "../../scenarios/t3.ts";
import { HUB_HOME } from "./hub.ts";
import { scenarioCredential } from "./scenarioAuth.ts";

const Ticket = Schema.Struct({ ticket: Schema.String });
const Credential = Schema.Struct({ credential: Schema.String });

/** The session cookie a credential (the dev token or a pairing code) signs in with. */
const cookieFor = Effect.fn("regression.cookieFor")(function* (origin: string, credential: string) {
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin });
  const response = yield* client.auth
    .browserSession({ payload: { credential }, responseMode: "response-only" })
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  return Cookies.toCookieHeader(response.cookies);
}, Effect.provide(FetchHttpClient.layer));

/** The typed RPC client of a session that `request` authenticates, built into the caller's scope. */
const connect = Effect.fn("regression.connect")(function* (
  origin: string,
  authenticate: (
    request: HttpClientRequest.HttpClientRequest,
  ) => HttpClientRequest.HttpClientRequest,
) {
  const { ticket } = yield* HttpClient.execute(
    authenticate(HttpClientRequest.post(`${origin}/api/auth/websocket-ticket`)),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Ticket)),
    Effect.provide(FetchHttpClient.layer),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
});

/** The person: the dev token the browser signs in with counts as the person on a stack run from source. */
export const personClient = Effect.fn("regression.personClient")(function* (
  origin: string,
  home = HUB_HOME,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const credential = yield* fs.readFileString(path.join(home, "browser-dev-token"));
  const cookie = yield* cookieFor(origin, credential.trim());
  return yield* connect(origin, HttpClientRequest.setHeader("cookie", cookie));
});

/** A session the CLI issued: a bot, so never the person. */
export const cliClient = Effect.fn("regression.cliClient")(function* (
  origin: string,
  home = HUB_HOME,
) {
  const issued = yield* makeState(home).cli(["auth", "session", "issue", "--token-only"]);
  return yield* connect(origin, HttpClientRequest.bearerToken(issued.stdout.trim()));
});

/** A device that paired with a one-time link and that no confirmed device has confirmed. */
export const pairedClient = Effect.fn("regression.pairedClient")(function* (
  origin: string,
  home = HUB_HOME,
) {
  const token = yield* scenarioCredential(home, origin).pipe(Effect.provide(FetchHttpClient.layer));
  const { credential } = yield* HttpClient.execute(
    HttpClientRequest.post(`${origin}/api/auth/pairing-token`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe({}),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Credential)),
    Effect.provide(FetchHttpClient.layer),
  );
  const cookie = yield* cookieFor(origin, credential);
  return yield* connect(origin, HttpClientRequest.setHeader("cookie", cookie));
});

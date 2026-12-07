// @effect-diagnostics nodeBuiltinImport:off - A retry must match the approved HTTP body byte for byte.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpServerRequest,
} from "effect/http";
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import { MCP_GATEWAY_PATH_PREFIX, McpGateway } from "../mcp/McpGateway.ts";
import { gatewayStillAllows } from "../mcp/mcpGatewayPolicy.ts";
import { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  approveUpstreamCall,
  gatewayAction,
  makeUpstreamAutoLookup,
} from "./upstreamMcpApproval.ts";
import { payloadHash, sensitiveApprovalRequired } from "./sensitiveActions.ts";

export { RequestInit } from "effect/http/FetchHttpClient";

const JsonText = Schema.fromJsonString(Schema.Unknown);
const decodeBody = Schema.decodeUnknownOption(JsonText);
const encodeBody = Schema.encodeSync(JsonText);

/** Forward the JSON the approval parser sees, even when an input repeats an object field. */
const normalizeBody = (request: HttpClientRequest.HttpClientRequest) => {
  if (request.method !== "POST" || request.body._tag !== "Uint8Array") return request;
  const parsed = decodeBody(new TextDecoder().decode(request.body.body));
  return Option.isSome(parsed)
    ? HttpClientRequest.bodyText(request, encodeBody(parsed.value), "application/json")
    : request;
};

export const layer = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const fetch = HttpClient.mapRequest(yield* HttpClient.HttpClient, normalizeBody);
    const sessions = yield* McpSessionRegistry;
    const gateway = yield* McpGateway;
    const settings = yield* ServerSettingsService;
    const projections = yield* ProjectionStoreV2;
    const allowsAuto = yield* makeUpstreamAutoLookup;
    const approvedHere = new WeakMap<HttpServerRequest.HttpServerRequest, string>();

    return HttpClient.transform(fetch, (send, outgoing) =>
      Effect.gen(function* () {
        if (outgoing.method !== "POST") return yield* send;
        const refusal = HttpClientResponse.fromWeb(
          outgoing,
          Response.json(
            { error: "mcp_approval_required", message: sensitiveApprovalRequired },
            { status: 403 },
          ),
        );
        if (outgoing.body._tag !== "Uint8Array") return refusal;
        const body = outgoing.body.body;
        const action = gatewayAction(body);
        if (action.kind === "read") return yield* send;
        if (action.kind === "invalid") return refusal;
        const incoming = Option.getOrUndefined(
          yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest),
        );
        if (!incoming) return refusal;
        const url = Option.getOrUndefined(requestUrl(incoming));
        if (!url?.pathname.startsWith(MCP_GATEWAY_PATH_PREFIX)) return refusal;
        const token = parseBearerToken(incoming) ?? "";
        const scope = yield* sessions.resolve(token);
        if (!scope) return refusal;
        const name = url.pathname.slice(MCP_GATEWAY_PATH_PREFIX.length);
        const route = yield* gateway.upstream(scope, name);
        if (!route || outgoing.url !== route.upstream.transport.url) return refusal;
        const fingerprint = payloadHash({
          session: scope.thread.providerSessionId,
          upstream: route.upstream,
          body: NodeCrypto.createHash("sha256").update(body).digest("hex"),
        });
        if (approvedHere.get(incoming) !== fingerprint) {
          const approval = yield* approveUpstreamCall(scope, route.upstream, body, allowsAuto);
          if (approval === "refused") return refusal;
          if (approval === "approved") approvedHere.set(incoming, fingerprint);
        }
        const current = yield* sessions.resolve(token);
        const allowed = yield* Effect.gen(function* () {
          return gatewayStillAllows(
            yield* settings.getSettings,
            yield* projections.getThreadShell(scope.thread.threadId),
            route.upstream,
          );
        }).pipe(Effect.orElseSucceed(() => false));
        if (
          current?.thread.providerSessionId !== scope.thread.providerSessionId ||
          !(yield* route.active) ||
          !allowed
        )
          return HttpClientResponse.fromWeb(outgoing, new Response(null, { status: 404 }));
        return yield* send;
      }),
    );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

// @effect-diagnostics nodeBuiltinImport:off - A retry must match the approved HTTP body byte for byte.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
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
import {
  effectiveMcpServerKey,
  makeMcpOriginLookup,
  mcpServerTransport,
} from "./mcpServerOrigins.ts";
import { payloadHash, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import { makeSensitiveCompletion } from "./sensitiveCards.ts";
import { reportUpstreamReply, upstreamReplyMissing } from "./upstreamApprovalReply.ts";

export { RequestInit } from "effect/http/FetchHttpClient";

const JsonText = Schema.fromJsonString(Schema.Unknown);
const decodeBody = Schema.decodeUnknownOption(JsonText);
const encodeBody = Schema.encodeSync(JsonText);

type UpstreamApproval = Effect.Success<typeof makeSensitiveCompletion> & {
  readonly fingerprint: string;
  fallback: string;
};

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
    const originOf = yield* makeMcpOriginLookup;
    const approvedHere = new WeakMap<HttpServerRequest.HttpServerRequest, UpstreamApproval>();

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
        const getServer = Effect.gen(function* () {
          const configured = yield* settings.getSettings;
          const thread = yield* projections.getThreadShell(scope.thread.threadId);
          if (!thread || !gatewayStillAllows(configured, thread, route.upstream)) return undefined;
          const key = effectiveMcpServerKey(configured, thread.projectId, name);
          const transport = mcpServerTransport(configured, key);
          if (!transport) return undefined;
          return { addedBy: yield* originOf(key, transport) };
        }).pipe(Effect.orElseSucceed(() => undefined));
        const server = yield* getServer;
        if (!server) return refusal;
        const ownerAdded = server.addedBy === "owner";
        const fingerprint = payloadHash({
          session: scope.thread.providerSessionId,
          upstream: route.upstream,
          body: NodeCrypto.createHash("sha256").update(body).digest("hex"),
        });
        let receipt = approvedHere.get(incoming);
        if (receipt?.fingerprint !== fingerprint) {
          const outcome = {
            ...(yield* makeSensitiveCompletion),
            fingerprint,
            fallback: upstreamReplyMissing,
          };
          const requestScope = yield* Effect.serviceOption(Scope.Scope);
          if (Option.isSome(requestScope))
            yield* Scope.addFinalizer(
              requestScope.value,
              Effect.suspend(() => outcome.finish(outcome.fallback)),
            );
          const approval = yield* approveUpstreamCall(
            scope,
            {
              ...route.upstream,
              ...(server.addedBy === undefined ? {} : { addedBy: server.addedBy }),
            },
            body,
            allowsAuto,
            outcome.completion,
          ).pipe(
            Effect.catchTags({
              ApprovalWaitTimedOut: (error) =>
                Effect.succeed(
                  HttpClientResponse.fromWeb(
                    outgoing,
                    Response.json({ message: error.message }, { status: 408 }),
                  ),
                ),
            }),
          );
          if (typeof approval !== "string") return approval;
          if (approval === "refused") return refusal;
          receipt = approval === "approved" ? outcome : undefined;
          if (receipt) approvedHere.set(incoming, receipt);
        }
        return yield* Effect.gen(function* () {
          const current = yield* sessions.resolve(token);
          const currentServer = yield* getServer;
          if (
            current?.thread.providerSessionId !== scope.thread.providerSessionId ||
            !(yield* route.active) ||
            !currentServer ||
            (!receipt && ownerAdded && currentServer.addedBy !== "owner")
          ) {
            if (receipt)
              yield* receipt.finish("The MCP server is no longer available to this thread.");
            return HttpClientResponse.fromWeb(outgoing, new Response(null, { status: 404 }));
          }
          const response = yield* send;
          if (!receipt) return response;
          if (response.status === 401) {
            // The same incoming request may retry with a refreshed token.
            receipt.fallback = "The MCP server requires sign-in.";
            return response;
          }
          if (response.status < 200 || response.status >= 300) {
            yield* receipt.finish(`The MCP server returned HTTP ${response.status}.`);
            return response;
          }
          receipt.fallback = upstreamReplyMissing;
          return reportUpstreamReply(response, action.id, receipt.finish);
        }).pipe(
          Effect.onExit((exit) =>
            receipt && Exit.isFailure(exit)
              ? receipt.finish("The connection to the MCP server ended before a result arrived.")
              : Effect.void,
          ),
        );
      }),
    );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

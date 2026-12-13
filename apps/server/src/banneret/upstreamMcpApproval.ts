import { workspacePolicyFor } from "./workspacePolicy.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Hash the exact bytes that the gateway forwards.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { McpGatewayUpstream } from "../mcp/McpGateway.ts";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import { payloadHash } from "./sensitiveActions.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";

const endpointOf = (url: string) =>
  URL.canParse(url) ? new URL(url).origin : "Configured endpoint";

const protocolOnly = new Set([
  "initialize",
  "server/discover",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
  "completion/complete",
]);
export const rpcMessageId = Schema.Union([Schema.Number, Schema.String, Schema.Null]);
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.String,
      id: Schema.optionalKey(rpcMessageId),
      params: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

const decodeResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: rpcMessageId,
      method: Schema.optionalKey(Schema.Never),
      result: Schema.optionalKey(Schema.Unknown),
      error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
    }).check(Schema.makeFilter((message) => "result" in message !== "error" in message)),
  ),
);

export const gatewayAction = (body: Uint8Array | undefined) => {
  if (!body) return { kind: "read" as const };
  const json = new TextDecoder().decode(body);
  if (Option.isSome(decodeResponse(json))) return { kind: "read" as const };
  const parsed = decodeMessage(json);
  if (Option.isNone(parsed)) return { kind: "invalid" as const };
  const { method, params } = parsed.value;
  if (
    protocolOnly.has(method) ||
    (parsed.value.id === undefined && method.startsWith("notifications/"))
  )
    return { kind: "read" as const };
  if (
    method !== "tools/call" ||
    typeof params !== "object" ||
    !params ||
    !("name" in params) ||
    typeof params.name !== "string"
  )
    return { kind: "invalid" as const };
  const tool = params.name;
  const args = "arguments" in params ? params.arguments : {};
  return { kind: "call" as const, tool, args, id: parsed.value.id };
};

export const approveUpstreamCall = Effect.fnUntraced(function* (
  scope: McpThreadInvocationScope,
  upstream: McpGatewayUpstream,
  body: Uint8Array | undefined,
  completion?: Effect.Effect<string | null>,
) {
  const approvals = (yield* workspacePolicyFor({
    environmentId: scope.environmentId,
    threadId: scope.thread.threadId,
  }))?.approvals;
  if (!approvals) return "auto" as const;
  const action = gatewayAction(body);
  if (action.kind === "read") return "read" as const;
  // A body that cannot be read could carry any tool, a listed one included.
  if (action.kind === "invalid" || body === undefined) return "refused" as const;
  const { name, transport } = upstream;
  // The gateway runs only the member's own servers; a company's go through the plugin proxy.
  const tool = { server: name, tool: action.tool, surface: "upstream" as const };
  if (!approvals.asksFirst(tool)) return "auto" as const;
  return (yield* requestSensitiveDispatch(scope.environmentId, {
    surface: "upstream",
    name: action.tool,
    tool,
    threadId: scope.thread.threadId,
    title: `${name} · ${action.tool}`,
    ...(completion === undefined ? {} : { completion }),
    target: {
      server: name,
      endpoint: endpointOf(transport.url),
      arguments: action.args,
      fingerprint: payloadHash(transport),
      bodyHash: NodeCrypto.createHash("sha256").update(body).digest("hex"),
    },
  }))
    ? ("approved" as const)
    : ("refused" as const);
});

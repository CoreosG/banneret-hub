import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
// @effect-diagnostics nodeBuiltinImport:off - Hash the exact bytes that the gateway forwards.
import * as NodeCrypto from "node:crypto";
import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  mcpAutoMethod,
  mcpAutoStatusMethod,
  type McpAutoInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import type { McpGatewayUpstream } from "../mcp/McpGateway.ts";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { setUpstreamMcpAuto, upstreamMcpAuto } from "./plugins/threadSettings.ts";
import { dispatchKind, knownDispatch, payloadHash } from "./sensitiveActions.ts";
import { makeSensitiveCompletion, requestSensitiveDispatch } from "./sensitiveCards.ts";

const isRefusal = Schema.is(EnvironmentAuthorizationError);
const refusal = (message: string) =>
  new EnvironmentAuthorizationError({ requiredScope: AuthSettingsWriteScope, message });
const endpointOf = (url: string) =>
  URL.canParse(url) ? new URL(url).origin : "Configured endpoint";

export const mcpAutoHandler = (person: Effect.Effect<boolean>) => {
  const run = Effect.fnUntraced(
    function* (input: McpAutoInput) {
      const { server } = input;
      const allowAuto = "allowAuto" in input ? input.allowAuto : undefined;
      const settings = yield* ServerSettingsService;
      const getTransport = Effect.map(settings.getSettings, (value) =>
        Object.hasOwn(value.mcpServers, server) ? value.mcpServers[server]?.transport : undefined,
      );
      const transport = yield* getTransport;
      if (transport?.type !== "http") return { allowAuto: false, canChange: false };
      const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
      if (!(yield* resolveWorkspacePolicy("approvals", { environmentId: environment })))
        return { allowAuto: true, canChange: false };
      const canChange = yield* person;
      const fingerprint = payloadHash(transport);
      const current = yield* upstreamMcpAuto(server, fingerprint);
      if (allowAuto === undefined) return { allowAuto: current, canChange };
      if (!canChange)
        return yield* refusal("Only a confirmed device can change Auto for an MCP server.");
      if (current === allowAuto) return { allowAuto, canChange };
      const outcome = yield* makeSensitiveCompletion;
      return yield* Effect.gen(function* () {
        const approved = yield* requestSensitiveDispatch(environment, {
          surface: "ws",
          name: mcpAutoMethod,
          title: allowAuto ? `Allow Auto for ${server}` : `Require approval for ${server}`,
          target: { server, endpoint: endpointOf(transport.url), allowAuto, fingerprint },
          completion: outcome.completion,
        }).pipe(Effect.mapError((error) => refusal(error.message)));
        if (!approved || !(yield* person))
          return yield* refusal("The MCP server setting was not approved.");
        if (payloadHash((yield* getTransport) ?? null) !== fingerprint)
          return yield* refusal("The MCP server changed while approval was pending.");
        yield* setUpstreamMcpAuto(server, allowAuto ? fingerprint : null).pipe(
          Effect.mapError(() => refusal("The MCP server setting is unavailable.")),
        );
        return { allowAuto, canChange };
      }).pipe(outcome.observe(() => null));
    },
    Effect.mapError((cause) =>
      isRefusal(cause) ? cause : refusal("The MCP server setting is unavailable."),
    ),
  );
  return {
    [mcpAutoMethod]: run,
    [mcpAutoStatusMethod]: ({ server }: { readonly server: string }) => run({ server }),
  };
};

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
  const fixed = (["mcp", "local", "ws", "peer", "workflow"] as const).some(
    (surface) => knownDispatch(surface, tool) && dispatchKind(surface, tool, args) === "sensitive",
  );
  return { kind: "call" as const, tool, args, fixed, id: parsed.value.id };
};

export const makeUpstreamAutoLookup = Effect.gen(function* () {
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  const config = yield* Effect.serviceOption(ServerConfig);
  if (Option.isNone(fs) || Option.isNone(path) || Option.isNone(config))
    return (_name: string, _fingerprint: string) => Effect.succeed(false);
  const context = Context.make(FileSystem.FileSystem, fs.value).pipe(
    Context.add(Path.Path, path.value),
    Context.add(ServerConfig, config.value),
  );
  return (name: string, fingerprint: string) =>
    upstreamMcpAuto(name, fingerprint).pipe(Effect.provideContext(context));
});

export const approveUpstreamCall = Effect.fnUntraced(function* (
  scope: McpThreadInvocationScope,
  upstream: McpGatewayUpstream,
  body: Uint8Array | undefined,
  allowsAuto: Effect.Success<typeof makeUpstreamAutoLookup>,
  completion?: Effect.Effect<string | null>,
) {
  if (
    !(yield* resolveWorkspacePolicy("approvals", {
      environmentId: scope.environmentId,
      threadId: scope.thread.threadId,
    }))
  )
    return "auto" as const;
  const action = gatewayAction(body);
  if (action.kind === "read") return "read" as const;
  if (action.kind === "invalid" || body === undefined) return "refused" as const;
  const { name, transport } = upstream;
  const fingerprint = payloadHash(transport);
  if (!action.fixed && (yield* allowsAuto(name, fingerprint))) return "auto" as const;
  return (yield* requestSensitiveDispatch(scope.environmentId, {
    surface: "upstream",
    name: action.tool,
    threadId: scope.thread.threadId,
    title: `${name} · ${action.tool}`,
    ...(completion === undefined ? {} : { completion }),
    target: {
      server: name,
      endpoint: endpointOf(transport.url),
      arguments: action.args,
      fingerprint,
      bodyHash: NodeCrypto.createHash("sha256").update(body).digest("hex"),
    },
  }))
    ? ("approved" as const)
    : ("refused" as const);
});

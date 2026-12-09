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
import { mcpServerOrigin } from "./mcpServerOrigins.ts";
import {
  setUpstreamMcpAuto,
  upstreamMcpAuto,
  type UpstreamMcpOrigin,
} from "./plugins/threadSettings.ts";
import { fixedGatewayAction, payloadHash } from "./sensitiveActions.ts";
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
      const getServer = Effect.map(settings.getSettings, (value) =>
        Object.hasOwn(value.mcpServers, server) ? value.mcpServers[server] : undefined,
      );
      const entry = yield* getServer;
      const transport = entry?.transport;
      if (transport?.type !== "http") return { allowAuto: false, canChange: false };
      if ((yield* mcpServerOrigin({ name: server }, transport)) === "owner") {
        if (allowAuto !== undefined)
          return yield* refusal("This MCP server uses Auto because the owner added it.");
        return { allowAuto: true, canChange: false };
      }
      const canChange = yield* person;
      const fingerprint = payloadHash(transport);
      const current = yield* upstreamMcpAuto(server, fingerprint);
      if (allowAuto === undefined) return { allowAuto: current, canChange };
      if (!canChange)
        return yield* refusal("Only a confirmed device can change Auto for an MCP server.");
      if (current === allowAuto) return { allowAuto, canChange };
      const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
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
        const latest = yield* getServer;
        if (
          !latest ||
          payloadHash(latest.transport) !== fingerprint ||
          (yield* mcpServerOrigin({ name: server }, latest.transport)) === "owner"
        )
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

export const gatewayAction = (body: Uint8Array | undefined) => {
  if (!body) return { kind: "read" as const };
  const parsed = decodeMessage(new TextDecoder().decode(body));
  if (Option.isNone(parsed)) return { kind: "invalid" as const };
  const { method, params } = parsed.value;
  if (protocolOnly.has(method)) return { kind: "read" as const };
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
  const fixed = fixedGatewayAction(tool, args);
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
  upstream: McpGatewayUpstream & { readonly addedBy?: UpstreamMcpOrigin["writer"] },
  body: Uint8Array | undefined,
  allowsAuto: Effect.Success<typeof makeUpstreamAutoLookup>,
  completion?: Effect.Effect<string | null>,
) {
  const action = gatewayAction(body);
  if (action.kind === "read") return "read" as const;
  if (action.kind === "invalid" || body === undefined) return "refused" as const;
  const { name, transport } = upstream;
  const fingerprint = payloadHash(transport);
  if (!action.fixed && (upstream.addedBy === "owner" || (yield* allowsAuto(name, fingerprint))))
    return "auto" as const;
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

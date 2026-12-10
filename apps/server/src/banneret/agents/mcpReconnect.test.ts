// @effect-diagnostics nodeBuiltinImport:off -- Bind the isolated HTTP server to the same loopback port after restart.
import * as NodeHttp from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { FetchHttpClient, HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ServerSettings from "../../serverSettings.ts";

it.live("an existing MCP client reinitializes with the same bearer after the Hub restarts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const config = yield* Layer.build(
        ServerConfig.layerTest(process.cwd(), { prefix: "hub-mcp-reconnect-" }),
      );
      const tools = Toolkit.make(
        Tool.make("reconnect_probe", {
          parameters: Schema.Struct({ value: Schema.optionalKey(Schema.String) }),
          success: Schema.String,
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }),
      );
      const routes = McpHttpServer.layerMcpTransport(
        McpHttpServer.toolkitRegistration(
          tools,
          McpToolAccess.toLayer(tools, {
            reconnect_probe: McpToolAccess.reads(() => Effect.succeed("ok")),
          }),
        ),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provideMerge(McpSessionRegistry.layer),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("mcp-reconnect")),
          }),
        ),
        Layer.provide(Layer.succeedContext(config)),
      );
      const start = (port: number) =>
        HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port })),
          Layer.build,
        );
      const threadId = ThreadId.make("mcp-reconnect");
      const protocolVersion = "2025-06-18";
      const http = yield* HttpClient.HttpClient;
      const post = (endpoint: string, authorization: string, method: string, sessionId?: string) =>
        http.post(endpoint, {
          headers: {
            authorization,
            accept: "application/json, text/event-stream",
            ...(sessionId === undefined
              ? {}
              : { "mcp-session-id": sessionId, "mcp-protocol-version": protocolVersion }),
          },
          body: HttpBody.jsonUnsafe({
            jsonrpc: "2.0",
            ...(method === "notifications/initialized" ? {} : { id: 1 }),
            method,
            params:
              method === "initialize"
                ? {
                    protocolVersion,
                    capabilities: {},
                    clientInfo: { name: "reconnecting-client", version: "1" },
                  }
                : {},
          }),
        });
      const openSession = Effect.fnUntraced(function* (endpoint: string, bearer: string) {
        const initialized = yield* post(endpoint, bearer, "initialize");
        expect(initialized.status).toBe(200);
        yield* initialized.text;
        const sessionId = initialized.headers["mcp-session-id"];
        if (sessionId === undefined) throw new Error("Missing MCP session id");
        expect((yield* post(endpoint, bearer, "notifications/initialized", sessionId)).status).toBe(
          202,
        );
        const listing = yield* post(endpoint, bearer, "tools/list", sessionId);
        expect(listing.status).toBe(200);
        expect(yield* listing.json).toMatchObject({
          result: { tools: [{ name: "reconnect_probe" }] },
        });
        return sessionId;
      });
      const { endpoint, bearer, sessionId } = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* start(0);
          const registry = Context.get(context, McpSessionRegistry.McpSessionRegistry);
          const issued = yield* registry.issue({
            threadId,
            providerInstanceId: ProviderInstanceId.make("codex"),
          });
          const { endpoint, authorizationHeader: bearer } = issued.config;
          return { endpoint, bearer, sessionId: yield* openSession(endpoint, bearer) };
        }),
      );
      const port = Number(new URL(endpoint).port);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* start(port);
          expect((yield* post(endpoint, bearer, "tools/list", sessionId)).status).toBe(404);
          expect(yield* openSession(endpoint, bearer)).not.toBe(sessionId);
          yield* Context.get(context, McpSessionRegistry.McpSessionRegistry).revokeThread(threadId);
        }),
      );
      yield* start(port);
      const revoked = yield* post(endpoint, bearer, "initialize");
      expect(revoked.status).toBe(401);
      yield* revoked.text;
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    ),
  ),
);

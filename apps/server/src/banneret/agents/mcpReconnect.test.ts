// oxlint-disable effecttsgo/node-builtin-import -- Bind the isolated HTTP server to the same loopback port after restart.
import * as NodeHttp from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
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
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";

it.effect("persists expiry when the Hub restarts behind the bearer checkpoint", () =>
  Effect.gen(function* () {
    const config = yield* Layer.build(
      ServerConfig.layerTest(process.cwd(), { prefix: "hub-mcp-clock-rollback-" }),
    );
    const registryLayer = McpSessionRegistry.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeedContext(config),
          NodeHttpServer.layerTest,
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("mcp-clock-rollback")),
          }),
        ),
      ),
    );
    const registry = Effect.map(Layer.build(Layer.fresh(registryLayer)), (context) =>
      Context.get(context, McpSessionRegistry.McpSessionRegistry),
    );
    yield* TestClock.setTime(10_000);
    const issued = yield* (yield* registry).issue({
      threadId: ThreadId.make("clock-rollback"),
      providerInstanceId: ProviderInstanceId.make("codex"),
    });
    const bearer = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect(yield* (yield* registry).resolve(bearer)).toBeDefined();

    yield* TestClock.setTime(5_000);
    expect(yield* (yield* registry).resolve(bearer)).toBeUndefined();
    yield* TestClock.setTime(10_000);
    expect(yield* (yield* registry).resolve(bearer)).toBeUndefined();
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live(
  "existing MCP bearers reconnect after restart and are revoked when threads are archived or deleted",
  () =>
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
        const { dbPath } = Context.get(config, ServerConfig.ServerConfig);
        const orchestration = Layer.unwrap(
          Effect.map(McpSessionRegistry.McpSessionRegistry, (registry) =>
            ProviderReplayHarness.layerWithRegistry(
              { name: "mcp-reconnect" },
              ProviderAdapterRegistry.layerFromAdapters([]),
              {
                databaseLayer: SqlitePersistence.layerFromPath(dbPath).pipe(
                  Layer.provide(NodeServices.layer),
                ),
                runEffectWorker: false,
                mcpRegistryLayer: Layer.succeed(McpSessionRegistry.McpSessionRegistry, registry),
              },
            ),
          ),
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
          Layer.provideMerge(orchestration),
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
        const instanceId = ProviderInstanceId.make("codex");
        const actions = ["thread.archive", "thread.delete"] as const;
        const protocolVersion = "2025-06-18";
        const http = yield* HttpClient.HttpClient;
        const post = (
          endpoint: string,
          authorization: string,
          method: string,
          sessionId?: string,
        ) =>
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
          expect(
            (yield* post(endpoint, bearer, "notifications/initialized", sessionId)).status,
          ).toBe(202);
          const listing = yield* post(endpoint, bearer, "tools/list", sessionId);
          expect(listing.status).toBe(200);
          expect(yield* listing.json).toMatchObject({
            result: { tools: [{ name: "reconnect_probe" }] },
          });
          return sessionId;
        });
        const beforeRestart = yield* Effect.scoped(
          Effect.gen(function* () {
            const context = yield* start(0);
            const registry = Context.get(context, McpSessionRegistry.McpSessionRegistry);
            const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
            return yield* Effect.forEach(actions, (action) =>
              Effect.gen(function* () {
                const threadId = ThreadId.make(`mcp-reconnect:${action}`);
                yield* orchestrator.dispatch({
                  type: "thread.create",
                  commandId: CommandId.make(`create:${threadId}`),
                  threadId,
                  projectId: ProjectId.make("mcp-reconnect"),
                  title: action,
                  modelSelection: { instanceId, model: "test-model" },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdBy: "user",
                  creationSource: "web",
                });
                const {
                  config: { endpoint, authorizationHeader: bearer },
                } = yield* registry.issue({ threadId, providerInstanceId: instanceId });
                return {
                  action,
                  threadId,
                  endpoint,
                  bearer,
                  sessionId: yield* openSession(endpoint, bearer),
                };
              }),
            );
          }),
        );
        const port = Number(new URL(beforeRestart[0]!.endpoint).port);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const context = yield* start(port);
            const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
            for (const { action, threadId, endpoint, bearer, sessionId } of beforeRestart) {
              expect((yield* post(endpoint, bearer, "tools/list", sessionId)).status).toBe(404);
              const newSession = yield* openSession(endpoint, bearer);
              expect(newSession).not.toBe(sessionId);
              yield* orchestrator.dispatch({
                type: action,
                commandId: CommandId.make(`end:${threadId}`),
                threadId,
              });
              expect((yield* post(endpoint, bearer, "tools/list", newSession)).status).toBe(401);
            }
          }),
        );
        yield* start(port);
        for (const { endpoint, bearer } of beforeRestart) {
          expect((yield* post(endpoint, bearer, "initialize")).status).toBe(401);
        }
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
      ),
    ),
);

// oxlint-disable effecttsgo/node-builtin-import -- exercises local manifest and MCP servers.
import { NodeHttpServer } from "@effect/platform-node";
import { HttpRouter, HttpClient, HttpBody } from "effect/http";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import * as Activity from "../../preview/PreviewAgentActivity.ts";
import { setLevel, pluginSource } from "./levels.ts";
import { memorySettingsHandlers } from "../memory/settings.ts";
import { pluginRoute } from "./proxy.ts";
import { storedTransport } from "./transport.ts";
import * as NodeHttp from "node:http";
import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ThreadId,
  RunId,
  ProviderInstanceId,
  WsRpcGroup,
  type OrchestrationProjectShell,
  type ServerProvider,
} from "@t3tools/contracts";
import { approvalHandlers } from "./approvalHandlers.ts";
import { approvalLifecycle, approvalMachine } from "./approvals.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { McpServer } from "effect/ai";
import * as Queue from "effect/Queue";
import { Features, layer as featureLayer } from "../Features.ts";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import {
  ServerEnvironment,
  ServerEnvironmentIdentity,
} from "../../environment/ServerEnvironment.ts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { layerMemory } from "../../persistence/Sqlite.ts";

import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import { liveThreadShell, idleThreadProjection } from "../../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { approvalStore } from "./approvalStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { memoryAccess } from "../memory/access.ts";
import { put } from "../Workspaces.ts";
import { checkContractVersion, pluginHandlers, readPlugins, versionNotice } from "./registry.ts";
import * as Secrets from "../../auth/ServerSecretStore.ts";
import { McpSessionRegistry } from "./session.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { approvalTimeoutMessage, raiseSensitiveCard } from "../sensitiveCards.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { everyToolAsks, listAsks } from "../safeguards.testkit.ts";

const waitMs = 10 * 60_000;
const timeoutMessage = approvalTimeoutMessage(waitMs);

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
  deviceConfirmation: true,
}));

const templateEndpoint = process.env.BANNERET_TEMPLATE_MCP;
const templateManifest = process.env.BANNERET_TEMPLATE_MANIFEST;
const manifest = {
  contractVersion: 1,
  source: "starter",
  description: "An in-memory board, skill library and notebook",
  capabilities: ["tasks", "skills", "memory"],
  auth: "per-user-token",
  atomicClaim: true,
};
const environmentId = EnvironmentId.make("plugin-test");
const peerId = EnvironmentId.make("plugin-peer");
const threadId = ThreadId.make("test-chat");
const providerInstanceId = ProviderInstanceId.make("codex");
const thread = {
  ...liveThreadShell(threadId),
  activeRunId: RunId.make("turn"),
  latestRunId: RunId.make("turn"),
};
let archivedAt: string | null = null;
const layers = Layer.mergeAll(
  layerMemory,
  Activity.layer,
  Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(PeerLinks)({
    get: (environmentId) =>
      Effect.succeedSome({
        environmentId,
        label: "Fixture Mac",
        urls: [],
        access: "auto",
        linkedAt: DateTime.makeUnsafe(0),
        expiresAt: DateTime.makeUnsafe(86_400_000),
        lastReachedAt: null,
        lastError: null,
      }),
  }),
  Layer.mock(ProjectionStoreV2)({
    getThreadShell: () => Effect.succeed(thread),
    getThread: () => Effect.succeed(idleThreadProjection(thread).thread),
  }),
  Layer.mock(ThreadManagementService)({
    getThreadShell: () =>
      Effect.succeed(archivedAt === null ? thread : { ...thread, archivedAt: archivedAt as never }),
    getThreadRecords: () => Effect.succeed(idleThreadProjection(thread)),
  }),
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  Layer.mock(ProviderRegistry)({
    getProviders: Effect.succeed([
      {
        instanceId: providerInstanceId,
        skills: [
          { name: "review", description: "Local review", path: "/unused", enabled: true },
          { name: "local-only", description: "Local skill", path: "/unused", enabled: true },
        ],
      } as unknown as ServerProvider,
    ]),
  }),
  Layer.mock(Registry.McpSessionRegistry)({
    resolve: (token) =>
      Effect.succeed(
        token === "session"
          ? {
              environmentId,
              requestNamespace: "test",
              thread: { threadId, providerInstanceId, providerSessionId: "session" },
              issuedAt: 0,
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
            }
          : undefined,
      ),
    issue: () =>
      Effect.succeed({
        config: {
          environmentId,
          threadId,
          providerInstanceId,
          providerSessionId: "session",
          endpoint: "http://localhost/mcp",
          authorizationHeader: "Bearer session",
          browserToolsAvailable: false,
        },
      }),
  }),
  Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
  ServerConfig.layerTest(process.cwd(), { prefix: "pl11-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(PlatformCrypto.layer));

it.effect("expires saved held calls on startup and as their deadlines pass without a read", () =>
  Effect.gen(function* () {
    const now = 2 * waitMs;
    yield* TestClock.setTime(now);
    const path = yield* Path.Path;
    const dir = path.dirname(yield* workspacesFilePath);
    yield* (yield* FileSystem.FileSystem).makeDirectory(dir, { recursive: true });
    const file = path.join(dir, "approvals.sqlite");
    const [old, recent] = yield* Effect.sync(() => {
      using db = new NodeSqlite.DatabaseSync(file);
      const store = approvalStore(db);
      const holdAt = (created: number) => {
        const row = store.hold({
          threadId,
          threadTitle: "Builder",
          destination: "peer",
          sensitive: true,
          turn: "turn",
          source: "banneret",
          name: "t3_thread_interrupt",
          args: '{"threadId":"target","stop":true}',
          context: "{}",
          allowAlways: false,
        });
        db.prepare("UPDATE calls SET created=?, expires=? WHERE id=?").run(
          created,
          created + waitMs,
          row.id,
        );
        return row.id;
      };
      return [holdAt(now - waitMs), holdAt(now - waitMs + 1)] as const;
    });
    yield* Layer.build(approvalLifecycle(McpServer.McpServer));
    const approvals = yield* approvalMachine(environmentId);
    using db = new NodeSqlite.DatabaseSync(file);
    const state = db.prepare("SELECT state, reason FROM calls WHERE id=?");
    expect(state.get(old)).toEqual({ state: "expired", reason: timeoutMessage });
    expect(state.get(recent)?.state).toBe("pending");

    const updates = yield* approvals.updates.pipe(Stream.toQueue({ capacity: "unbounded" }));
    yield* Queue.take(updates);
    yield* TestClock.adjust("1 millis");
    yield* Queue.take(updates);
    expect(state.get(recent)).toEqual({ state: "expired", reason: timeoutMessage });
    expect(yield* approvals.decide(recent, "once", "Ana", "")).toMatchObject({
      state: "expired",
    });

    const refused = yield* Deferred.make<void>();
    expect(
      yield* raiseSensitiveCard(environmentId, {
        key: "peer-delete-deadline",
        name: "t3_project_delete",
        surface: "peer",
        threadId,
        target: { environmentId: peerId },
        approve: Effect.succeed(true),
        refuse: Deferred.succeed(refused, undefined).pipe(Effect.asVoid),
      }),
    ).toBe(true);
    yield* Queue.take(updates);
    yield* TestClock.adjust(waitMs - 1);
    expect(yield* Deferred.isDone(refused)).toBe(false);
    yield* TestClock.adjust(1);
    yield* Deferred.await(refused);
    yield* Queue.take(updates);
    expect(yield* approvals.list()).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide(featureLayer.pipe(Layer.provideMerge(layers))),
    withCompanyPolicy,
  ),
);

it("accepts a deprecated contract version until its removal date, then refuses it", () => {
  const versions = [{ version: 1, removalDate: "2027-06-30" }, { version: 2 }];
  expect(checkContractVersion(1, "2027-06-30", versions).warning).toContain("2027-06-30");
  expect(checkContractVersion(1, "2027-07-01", versions).refused).toContain("accepts version 2.");
  expect(checkContractVersion(2, "2027-07-01", versions)).toEqual({});
  expect(checkContractVersion(1, "2027-07-01", versions.slice(0, 1)).refused).toContain(
    "Update Banneret Hub",
  );
  expect(versionNotice(1, "2027-06-30", versions)).toMatchObject({
    versionStatus: "retiring",
    worksUntil: "2027-06-30",
  });
  expect(versionNotice(1, "2027-07-01", versions)).toMatchObject({ versionStatus: "refused" });
  expect(versionNotice(2, "2027-07-01", versions)).toEqual({});
});

it.live("checks a Solo plugin's contract version when it is added and when it is read", () =>
  Effect.gen(function* () {
    let served: object = {};
    let mode = "ok";
    const fixture = yield* Effect.acquireDisposable(
      Effect.promise(async () => {
        const server = NodeHttp.createServer((_, response) => {
          if (mode === "missing") response.statusCode = 404;
          if (mode === "down") response.statusCode = 503;
          response.end(mode === "invalid" ? "not json" : JSON.stringify(served));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return server;
      }),
    );
    const address = fixture.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const workspaceId = "versions";
    yield* put({
      workspaces: [
        {
          id: workspaceId,
          name: "Versions",
          kind: "solo",
          updatedAt: "2026-01-01T00:00:00Z",
          projectKeys: [],
        },
        {
          id: "second",
          name: "Second",
          kind: "solo",
          updatedAt: "2026-01-01T00:00:00Z",
          projectKeys: [],
        },
        {
          id: "ent-company",
          name: "Company",
          kind: "enterprise",
          relay: { origin: "https://company.example.test", displayName: "Company" },
          updatedAt: "2026-01-01T00:00:00Z",
          projectKeys: [],
        },
      ],
    });
    const add = pluginHandlers["plugins.add"]({
      workspaceId,
      endpoint: `http://127.0.0.1:${address.port}/mcp`,
      token: Redacted.make(""),
    });
    const health = {
      source: "pulse",
      description: "Pulse",
      auth: "service",
      capabilities: ["health"],
    };

    for (const [problem, expected] of [
      ["missing", "Manifest not found"],
      ["down", "server is unavailable"],
      ["invalid", "not valid JSON"],
    ] as const) {
      mode = problem;
      expect((yield* Effect.flip(add)).message).toContain(expected);
    }
    mode = "ok";
    served = { ...health, contractVersion: 2 };
    expect(yield* Effect.flip(add)).toMatchObject({
      reason: "plugin_version",
      detail: "This plugin uses contract version 2. This Hub accepts version 1.",
    });
    served = health;
    expect((yield* Effect.flip(add)).message).toContain("plugin.json needs contractVersion");
    served = { ...health, source: "co-pulse", contractVersion: 1 };
    expect((yield* Effect.flip(add)).message).toContain("cannot start with co-");
    served = { ...health, contractVersion: 1, homepage: "https://example.org" };
    expect(yield* add).toMatchObject([{ source: "pulse", contractVersion: 1 }]);

    const personal = { kind: "default" } as const;
    expect(yield* pluginHandlers["plugins.list"]({ workspaceId: personal })).toEqual([]);
    const target = {
      workspaceId: personal,
      endpoint: `http://127.0.0.1:${address.port}/mcp`,
      token: Redacted.make(""),
    };
    const link = { workspaceId: personal, endpoint: target.endpoint };
    const preview = yield* pluginHandlers["plugins.preview"](link);
    expect(preview).toMatchObject({ source: "pulse", capabilities: ["health"], auth: "service" });
    expect(yield* pluginHandlers["plugins.list"](link)).toEqual([]);
    expect(
      yield* Effect.isFailure(
        pluginHandlers["plugins.preview"]({ ...link, workspaceId: "ent-company" }),
      ),
    ).toBe(true);
    const reviewed = { ...target, reviewId: preview.reviewId };
    expect(
      yield* Effect.isFailure(
        pluginHandlers["plugins.add"]({ ...reviewed, workspaceId: "second" }),
      ),
    ).toBe(true);
    served = { ...health, contractVersion: 1, description: "Changed" };
    expect((yield* Effect.flip(pluginHandlers["plugins.add"](reviewed))).message).toContain(
      "details changed",
    );
    expect(yield* pluginHandlers["plugins.list"](link)).toEqual([]);
    served = { ...health, contractVersion: 1 };
    expect(yield* pluginHandlers["plugins.add"](reviewed)).toMatchObject([{ source: "pulse" }]);
    expect(yield* Effect.isFailure(pluginHandlers["plugins.preview"](link))).toBe(true);
    expect(
      yield* pluginHandlers["plugins.add"]({ ...target, workspaceId: "second" }),
    ).toMatchObject([{ source: "pulse" }]);
    expect(
      yield* Effect.isFailure(
        pluginHandlers["plugins.add"]({ ...target, workspaceId: "ent-company" }),
      ),
    ).toBe(true);
    expect((yield* Effect.flip(pluginHandlers["plugins.add"](target))).message).toContain(
      'The plugin "pulse" is already installed in this workspace.',
    );
    served = { ...health, source: "other", contractVersion: 1 };
    expect((yield* Effect.flip(pluginHandlers["plugins.add"](target))).message).toContain(
      'The plugin "pulse" already provides health',
    );
    expect(yield* pluginHandlers["plugins.list"]({ workspaceId: personal })).toMatchObject([
      { source: "pulse" },
    ]);
    expect(
      yield* pluginHandlers["plugins.remove"]({ workspaceId: personal, source: "pulse" }),
    ).toEqual([]);

    // A task provider's claim declaration crosses the wire, and changing only it asks for a new review.
    const board = { ...health, source: "board", capabilities: ["tasks"], contractVersion: 1 };
    served = board;
    expect((yield* Effect.flip(pluginHandlers["plugins.preview"](link))).message).toContain(
      "needs atomicClaim",
    );
    served = { ...board, atomicClaim: true };
    const exclusive = yield* pluginHandlers["plugins.preview"](link);
    const wire = WsRpcGroup.requests.get("plugins.preview")!.successSchema as Schema.Codec<unknown>;
    expect(yield* Schema.encodeEffect(wire)(exclusive)).toMatchObject({ atomicClaim: true });
    served = { ...board, atomicClaim: false };
    expect(
      (yield* Effect.flip(
        pluginHandlers["plugins.add"]({ ...target, reviewId: exclusive.reviewId }),
      )).message,
    ).toContain("details changed");
    const shared = yield* pluginHandlers["plugins.preview"](link);
    expect(shared.atomicClaim).toBe(false);
    expect(
      yield* pluginHandlers["plugins.add"]({ ...target, reviewId: shared.reviewId }),
    ).toMatchObject([{ source: "board", atomicClaim: false }]);

    expect(yield* pluginHandlers["plugins.list"]({ workspaceId })).toMatchObject([
      { source: "pulse" },
    ]);
    expect(yield* pluginHandlers["plugins.list"]({ workspaceId: "second" })).toMatchObject([
      { source: "pulse" },
    ]);

    // What another Hub version may have saved: one without a version, one this Hub does not accept.
    const saved = (source: string, capability: string, extra: object) => ({
      manifest: { ...health, source, capabilities: [capability], ...extra },
      endpoint: "http://127.0.0.1:1/mcp",
      token: "",
    });
    const store = yield* Secrets.make;
    yield* store.set(
      "solo-plugins-" + NodeCrypto.createHash("sha256").update(workspaceId).digest("hex"),
      new TextEncoder().encode(
        JSON.stringify([
          saved("unversioned", "health", {}),
          saved("newer", "search", { contractVersion: 2 }),
        ]),
      ),
    );
    expect((yield* readPlugins(workspaceId)).map((p) => p.manifest.source)).toEqual([
      "unversioned",
    ]);
    const listed = yield* pluginHandlers["plugins.list"]({ workspaceId });
    expect(listed.map((p) => [p.source, "versionStatus" in p ? p.versionStatus : null])).toEqual([
      ["unversioned", null],
      ["newer", "refused"],
    ]);
    // Removing one keeps the refused entry until it is removed itself.
    expect(
      yield* pluginHandlers["plugins.remove"]({ workspaceId, source: "unversioned" }),
    ).toMatchObject([{ source: "newer" }]);
  }).pipe(
    Effect.scoped,
    Effect.provide(featureLayer.pipe(Layer.provideMerge(layers))),
    withCompanyPolicy,
  ),
);

it.live.each([true, false])(
  "installs and calls a scoped plugin with workspace approvals %s",
  (approvalPolicy) =>
    Effect.gen(function* () {
      const headers: string[] = [];
      const writes: unknown[] = [];
      const hintedCalls: unknown[] = [];
      const activity = yield* Activity.PreviewAgentActivity;
      const park = yield* activity.begin(threadId);
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(async () => {
          const server = NodeHttp.createServer(async (request, response) => {
            headers.push(request.headers.authorization ?? "");
            response.setHeader("content-type", "application/json");
            if (request.url === "/mcp") {
              if (request.method === "GET") {
                response.writeHead(405).end();
                return;
              }
              if (request.headers.authorization !== "Bearer demo-alice")
                response.writeHead(401).end();
              else {
                const chunks = [];
                for await (const chunk of request) chunks.push(chunk);
                const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                if (rpc.method === "tools/call" && rpc.params.name === "delete_issue")
                  writes.push(rpc);
                if (rpc.method === "tools/call" && rpc.params.name === "tasks_read")
                  hintedCalls.push(rpc);
                response.end(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result:
                      rpc.method === "tools/call"
                        ? rpc.params.arguments?.task?.startsWith("check ")
                          ? { isError: true, content: [] }
                          : { content: [] }
                        : {
                            tools: [
                              { name: "skills_get" },
                              { name: "tasks_read", annotations: { readOnlyHint: true } },
                              { name: "delete_issue" },
                              { name: "banneret_memory_propose" },
                              { name: "banneret_memory_search" },
                            ],
                          },
                  }),
                );
              }
            } else response.end(JSON.stringify(manifest));
          });
          await new Promise<void>((resolve, reject) =>
            server.once("error", reject).listen(0, "127.0.0.1", resolve),
          );
          return server;
        }),
      );
      const addr = fixture.address();
      if (!addr || typeof addr === "string") throw new Error("Missing fixture port");
      const endpoint = templateEndpoint ?? `http://127.0.0.1:${addr.port}/mcp`;
      const manifestUrl = templateManifest ?? `http://127.0.0.1:${addr.port}/plugin.json`;
      const workspaceId = "solo";
      yield* put({
        workspaces: [
          {
            id: workspaceId,
            name: "Solo",
            kind: "solo",
            updatedAt: "2026-01-01T00:00:00Z",
            projectKeys: ["path:plugin-test:/project"],
          },
        ],
      });
      const registry = yield* McpSessionRegistry;
      const issue = registry.issue({ threadId, providerInstanceId });
      const settings = yield* pluginHandlers["plugins.add"]({
        workspaceId,
        endpoint,
        manifestUrl,
        token: Redacted.make("demo-alice"),
      });
      expect(settings).toMatchObject([
        { source: "starter", capabilities: ["tasks", "skills", "memory"], auth: "per-user-token" },
      ]);
      expect(JSON.stringify(settings)).not.toContain("demo-alice");
      if (!templateManifest) expect(headers).toEqual([""]);
      const { config } = yield* issue;
      expect(config.soloPlugins?.pluginClaude).toHaveProperty("banneret-plugin-starter");
      expect(config.soloPlugins?.pluginCursor).toEqual({
        "banneret-plugin-starter": {
          type: "http",
          url: new URL("/banneret/plugins/starter", config.endpoint).href,
          headers: { Authorization: config.authorizationHeader },
        },
      });
      expect(Object.keys(config.soloPlugins?.pluginCodex ?? {})).toEqual([
        "mcp_servers.banneret-plugin-starter",
      ]);
      expect(JSON.stringify(config)).not.toContain("demo-alice");
      const approvalFile = (yield* workspacesFilePath).replace(
        /workspaces\.json$/,
        "approvals.sqlite",
      );
      const recovered =
        !approvalPolicy && !templateEndpoint
          ? yield* Effect.sync(() => {
              const args = { task: "existing-request" };
              const rpc = JSON.stringify({
                jsonrpc: "2.0",
                id: 82,
                method: "tools/call",
                params: { name: "delete_issue", arguments: args },
              });
              using db = new NodeSqlite.DatabaseSync(approvalFile);
              const store = approvalStore(db);
              return store.hold({
                threadId,
                threadTitle: "Builder",
                turn: "turn",
                source: pluginSource("starter"),
                destination: JSON.stringify([thread.projectId, workspaceId, null, endpoint]),
                name: "delete_issue",
                sensitive: true,
                args: JSON.stringify(args),
                context: JSON.stringify({
                  caller: {
                    environmentId,
                    requestNamespace: "test",
                    issuedAt: 0,
                    capabilities: ["orchestration"],
                    thread: { threadId, providerSessionId: "session", providerInstanceId },
                  },
                  transport: storedTransport(
                    new Request(endpoint, {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                    }),
                    endpoint,
                    rpc,
                  ),
                }),
                allowAlways: false,
              }).id;
            })
          : undefined;
      yield* HttpRouter.serve(Layer.merge(pluginRoute, approvalLifecycle(McpServer.McpServer)), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(Layer.build);
      if (recovered !== undefined) {
        using db = new NodeSqlite.DatabaseSync(approvalFile);
        const state = db.prepare("SELECT state FROM calls WHERE id=?");
        const approvals = yield* approvalMachine(environmentId);
        const result = yield* approvals.updates.pipe(
          Stream.map(() => state.get(recovered)?.state),
          Stream.filter((value) => value !== "pending" && value !== "running"),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
        expect(result).toMatchObject({ _tag: "Some", value: "ran" });
        expect(writes.shift()).toMatchObject({
          params: { arguments: { task: "existing-request" } },
        });
      }
      const http = yield* HttpClient.HttpClient;
      const server = config.soloPlugins?.pluginCursor?.["banneret-plugin-starter"];
      if (!server) throw new Error("Missing session plugin");
      const send = (
        token: string,
        body = '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
      ) =>
        http.post(new URL(server.url).pathname, {
          headers: { authorization: token, accept: "application/json, text/event-stream" },
          body: HttpBody.text(body, "application/json"),
        });
      expect((yield* send("Bearer invalid")).status).toBe(401);
      const listing = yield* send(server.headers.Authorization!);
      expect(listing.status).toBe(200);
      expect(yield* listing.text).toContain("skills_get");
      if (!templateEndpoint) {
        const subscription = yield* http.get(new URL(server.url).pathname, {
          headers: {
            authorization: server.headers.Authorization!,
            accept: "text/event-stream",
          },
        });
        const messages = yield* subscription.stream.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.filter((line) => line.startsWith(": connected") || line.startsWith("data:")),
          Stream.toQueue({ capacity: "unbounded" }),
        );
        expect(yield* Queue.take(messages)).toBe(": connected");
        expect(yield* (yield* send(server.headers.Authorization!)).text).toContain("tasks_read");
        const set = (enabled: boolean) =>
          Features.use((features) =>
            features.set({ workspaceId, feature: "providerIntegrations", enabled }),
          );
        yield* set(false);
        expect(yield* Queue.take(messages)).toContain("notifications/tools/list_changed");
        expect(yield* Queue.take(messages)).toContain("notifications/resources/list_changed");
        expect(yield* (yield* send(server.headers.Authorization!)).text).not.toContain(
          "tasks_read",
        );
        yield* set(true);
        expect(yield* Queue.take(messages)).toContain("notifications/tools/list_changed");
        expect(yield* (yield* send(server.headers.Authorization!)).text).toContain("tasks_read");
      }
      const call = (name: string) =>
        send(
          server.headers.Authorization!,
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name, arguments: {} },
          }),
        );
      yield* setLevel(threadId, pluginSource("starter"), "read");
      const readList = yield* (yield* send(server.headers.Authorization!)).text;
      expect(readList).toContain("skills_get");
      if (!templateEndpoint) expect(readList).toContain("tasks_read");
      expect(readList).not.toContain("banneret_memory_search");
      expect(yield* (yield* call("banneret_memory_search")).text).toContain("memory is off");
      if (!templateEndpoint) {
        yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
        yield* setLevel(threadId, pluginSource("starter"), "read_write");
        expect(yield* (yield* send(server.headers.Authorization!)).text).toContain(
          "banneret_memory_search",
        );
        yield* setLevel(threadId, pluginSource("starter"), "read");
      }
      expect(readList).not.toContain("delete_issue");
      if (!templateEndpoint)
        expect(yield* (yield* call("skills_get")).json).toMatchObject({ result: { content: [] } });
      expect(yield* (yield* call("delete_issue")).text).toContain("is set to read");
      yield* park;
      expect(yield* (yield* send(server.headers.Authorization!)).text).toContain("skills_get");
      expect(yield* (yield* call("skills_get")).text).toContain("parked between turns");
      const endTurn = yield* activity.begin(threadId);
      yield* Effect.addFinalizer(() => endTurn);
      yield* setLevel(threadId, pluginSource("starter"), "none");
      expect(yield* (yield* call("skills_get")).text).toContain("is set to none");
      yield* setLevel(threadId, pluginSource("starter"), "read_write");
      if (!approvalPolicy) {
        const response = yield* call("delete_issue").pipe(Effect.timeout("5 seconds"));
        expect(yield* response.json).toMatchObject({ result: { content: [] } });
        expect(yield* (yield* approvalMachine(environmentId)).list()).toEqual([]);
        if (!templateEndpoint) expect(writes).toHaveLength(1);
        return;
      }
      if (!templateEndpoint) {
        const approvals = yield* approvalMachine(environmentId);
        const nextCard = approvals.updates.pipe(
          Stream.mapEffect(() => approvals.list()),
          Stream.filter((rows) => rows.length > 0),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
          Effect.map((rows) => rows[0]!),
          Effect.timeout("5 seconds"),
        );
        const request = {
          jsonrpc: "2.0",
          id: 74,
          method: "tools/call",
          params: { name: "delete_issue", arguments: { task: "T398" } },
        };
        const submit = (body: typeof request) =>
          send(server.headers.Authorization!, JSON.stringify(body)).pipe(
            Effect.flatMap((res) => res.json),
            Effect.timeout("8 seconds"),
          );
        const hinted = yield* submit({
          ...request,
          params: { name: "tasks_read", arguments: { task: "T397" } },
        });
        expect(hinted).toMatchObject({ result: { content: [] } });
        expect(hintedCalls).toHaveLength(1);
        expect(yield* approvals.list()).toEqual([]);
        const token = ["gh", "p_", "Z".repeat(30)].join("");
        yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
        const refused = yield* submit({
          ...request,
          params: { name: "banneret_memory_propose", arguments: { task: token } },
        }).pipe(Effect.timeout("2 seconds"));
        expect(JSON.stringify(refused)).toContain("This message looks like it contains a secret.");
        expect(yield* approvals.list()).toEqual([]);

        const masked = yield* submit({
          ...request,
          params: { ...request.params, arguments: { task: `check ${token}` } },
        }).pipe(Effect.forkChild);
        const maskedCard = yield* nextCard;
        expect(JSON.parse(maskedCard.args)).toEqual({ task: "check [redacted]" });
        expect(JSON.stringify(maskedCard)).not.toContain(token);
        yield* approvals.decide(maskedCard.id, "once", "Ana", "");
        expect(yield* Fiber.join(masked)).toMatchObject({ result: { isError: true } });
        expect(writes.shift()).toMatchObject({ params: { arguments: { task: `check ${token}` } } });
        const failed = yield* approvals.list(threadId);
        expect(failed.find((row) => row.id === maskedCard.id)?.state).toBe("failed");
        expect(JSON.stringify(failed)).not.toContain(token);

        const peerCompletion = yield* Deferred.make<string | null>();
        expect(
          yield* raiseSensitiveCard(environmentId, {
            key: "peer-delete-test",
            name: "t3_project_delete",
            surface: "peer",
            threadId,
            target: { environmentId: peerId },
            approve: Effect.succeed(true),
            completion: Deferred.await(peerCompletion),
          }),
        ).toBe(true);
        const peerCard = yield* nextCard;
        expect(peerCard.turn).toBe(thread.activeRunId);
        const accepted = yield* approvals.decide(peerCard.id, "once", "Ana", "");
        expect(accepted.state).toBe("running");
        expect(yield* approvals.list()).toEqual([]);
        yield* Deferred.succeed(peerCompletion, "Confirm the calling device in Settings.");
        expect(yield* approvals.awaitOutcome(accepted)).toMatchObject({
          state: "failed",
          reason: "Approved, but Fixture Mac refused: Confirm the calling device in Settings.",
        });

        const held = yield* submit(request).pipe(Effect.forkChild);
        const first = yield* nextCard;
        expect(writes).toEqual([]);
        expect(first.allowAlways).toBe(false);
        yield* approvals.decide(first.id, "refuse", "Ana", "Use the hand-off.");
        expect(JSON.stringify(yield* Fiber.join(held))).toContain("Use the hand-off.");
        expect(JSON.stringify(yield* submit(request))).toContain("Use the hand-off.");
        expect(yield* approvals.list()).toEqual([]);
        const changed = { ...request, params: { ...request.params, arguments: { task: "T399" } } };
        const approved = yield* submit(changed).pipe(Effect.forkChild);
        const second = yield* nextCard;
        expect(second.id).not.toBe(first.id);
        const decide = (confirmed: boolean) =>
          approvalHandlers(Effect.succeed("Leo"), Effect.succeed(confirmed))["plugins.decide"]({
            id: second.id,
            choice: "once",
            reason: "",
          });
        expect(
          yield* Effect.flip(
            decide(true).pipe(
              Effect.provideService(WorkspacePolicySource, (target) =>
                target.threadId === "other-company-thread"
                  ? { approvals: everyToolAsks }
                  : undefined,
              ),
            ),
          ),
        ).toMatchObject({ detail: "No approval is required." });
        expect(yield* Effect.flip(decide(false))).toMatchObject({
          detail: expect.stringContaining("Only a confirmed device"),
        });
        expect(yield* decide(true)).toMatchObject({ id: second.id, actor: "Leo", state: "ran" });
        expect((yield* approvals.decide(second.id, "refuse", "Ana", "Too late")).actor).toBe("Leo");
        expect(yield* Fiber.join(approved)).toMatchObject({ result: { content: [] } });
        expect(writes).toEqual([changed]);
        const denied = yield* submit({
          ...request,
          params: { ...request.params, arguments: { task: "T400" } },
        }).pipe(Effect.forkChild);
        const third = yield* nextCard;
        yield* setLevel(threadId, pluginSource("starter"), "read");
        yield* approvals.decide(third.id, "once", "Leo", "");
        expect(yield* Fiber.join(denied)).toMatchObject({ result: { isError: true } });
        expect(writes).toEqual([changed]);

        // A held call past the approval deadline leaves Needs you and releases its caller.
        yield* setLevel(threadId, pluginSource("starter"), "read_write");
        const waiting = yield* submit({
          ...request,
          params: { ...request.params, arguments: { task: "T401" } },
        }).pipe(Effect.forkChild);
        const fourth = yield* nextCard;
        expect(fourth).not.toHaveProperty("expiresAt");
        const stored = (yield* workspacesFilePath).replace(/workspaces\.json$/, "approvals.sqlite");
        {
          using db = new NodeSqlite.DatabaseSync(stored);
          const age = 30 * 86_400_000;
          db.prepare("UPDATE calls SET created=created-?, expires=expires-? WHERE id=?").run(
            age,
            age,
            fourth.id,
          );
        }
        expect(yield* approvals.list()).toEqual([]);
        expect(yield* approvals.decide(fourth.id, "once", "Ana", "")).toMatchObject({
          state: "expired",
          reason: "Waiting for approval timed out after 10 minutes.",
        });
        expect(JSON.stringify(yield* Fiber.join(waiting))).toContain(
          "Waiting for approval timed out",
        );

        // A thread holds at most 20 calls waiting for a person; the next is refused with the reason, and a
        // decision makes room. Twenty rows are made through a second handle on the same file.
        const askAs = (n: number) =>
          submit({
            ...request,
            params: { ...request.params, arguments: { task: `T5${String(n).padStart(2, "0")}` } },
          });
        const pendingOf = () =>
          approvals
            .list(threadId)
            .pipe(Effect.map((rows) => rows.filter((r) => r.state === "pending")));
        {
          using db = new NodeSqlite.DatabaseSync(stored);
          const other = approvalStore(db);
          for (let n = 1; n <= 20; n++)
            other.hold({
              threadId,
              threadTitle: "Builder",
              destination: "tracker",
              sensitive: false,
              turn: "turn",
              source: pluginSource("starter"),
              name: "delete_issue",
              args: JSON.stringify({ n }),
              context: "{}",
              allowAlways: false,
            });
        }
        const full = yield* pendingOf();
        expect(full).toHaveLength(20);
        expect(JSON.stringify(yield* askAs(21))).toContain("20 calls waiting for a person");
        yield* approvals.decide(full[0]!.id, "refuse", "Ana", "Make room.");
        const late = yield* askAs(22).pipe(Effect.forkChild);
        yield* approvals.updates.pipe(
          Stream.mapEffect(() => pendingOf()),
          Stream.filter(
            (rows) => rows.length === 20 && rows.some((row) => row.args.includes("T522")),
          ),
          Stream.runHead,
        );

        // Archiving the thread ends the waiting call and deletes every row and rule of the thread.
        archivedAt = "2026-12-06T00:00:00.000Z";
        expect(yield* approvals.list(threadId)).toEqual([]);
        expect(JSON.stringify(yield* Fiber.join(late))).toContain("The original turn has ended.");
        {
          using db = new NodeSqlite.DatabaseSync(stored);
          expect(
            db.prepare("SELECT COUNT(*) AS n FROM calls WHERE threadId=?").get(threadId),
          ).toEqual({ n: 0 });
        }
        archivedAt = null;
      }
      if (templateEndpoint) {
        const skills = yield* send(
          server.headers.Authorization!,
          '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"skills_list","arguments":{}}}',
        );
        expect(skills.status).toBe(200);
        expect(yield* skills.json).toMatchObject({
          result: {
            structuredContent: {
              skills: [
                { name: "review", description: "Review a change" },
                { name: "local-only", description: "Local skill" },
              ],
            },
          },
        });
      }
      expect(yield* Effect.isSuccess(memoryAccess(threadId, environmentId))).toBe(false);
      expect(yield* pluginHandlers["plugins.remove"]({ workspaceId, source: "starter" })).toEqual(
        [],
      );
      expect((yield* send(server.headers.Authorization!)).status).toBe(404);
      expect((yield* issue).config.soloPlugins?.pluginClaude).toEqual({});
      expect(yield* Effect.isSuccess(memoryAccess(threadId, environmentId))).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(featureLayer.pipe(Layer.provideMerge(layers)), NodeHttpServer.layerTest),
      ),
      Effect.provideService(WorkspacePolicySource, (target) =>
        approvalPolicy &&
        (target.anyWorkspace || target.threadId === threadId || target.workspaceId === "solo")
          ? { approvals: listAsks("delete_issue", "t3_project_delete"), deviceConfirmation: true }
          : undefined,
      ),
    ),
);

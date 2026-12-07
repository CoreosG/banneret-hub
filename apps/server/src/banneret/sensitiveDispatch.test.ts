import { expect, it } from "@effect/vitest";
import {
  EnvironmentHttpApi,
  EnvironmentId,
  ProjectId,
  ThreadId,
  WsRpcGroup,
  mcpAutoMethod,
  mcpAutoStatusMethod,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";
import { HttpClient, HttpClientResponse, HttpRouter, HttpServerRequest } from "effect/http";
import { ServerEnvironment, ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { IssueService } from "../issue/IssueService.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import { layerInProcessMcpServer, toolkitRegistration } from "../mcp/McpHttpServer.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import { HandoffGit } from "../peer/handoff/HandoffGit.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import * as WorkflowAgentThreads from "../workflows/WorkflowAgentThreads.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import { classifyMcpRegistrations, holdWrite, sensitiveTools } from "./agents/mcp.ts";
import { installSensitiveWsDispatch } from "./chat/recipeSetupWs.ts";
import {
  peerApprovalHeader,
  peerApprovalHandlers,
  peerApprovalToolkit,
  peerPrepareTool,
  PeerWriteProof,
} from "./peerApproval.ts";
import { peerPairingApprovalRoute } from "./peerPairingDispatch.ts";
import { layer as transcriptRoutes } from "./peerTranscriptHttp.ts";
import { pluginRoute } from "./plugins/proxy.ts";
import { PeerMcpClient } from "./layers.ts";
import { Features } from "./Features.ts";
import { threadHandoffLayer } from "./handoffGuard.ts";
import { registerSensitiveCards, type SensitiveCard } from "./sensitiveCards.ts";
import { approvalMatches, dispatchKind, knownDispatch, payloadHash } from "./sensitiveActions.ts";
import {
  approveUpstreamCall,
  gatewayAction,
  makeUpstreamAutoLookup,
  mcpAutoHandler,
} from "./upstreamMcpApproval.ts";

const approvalDeadline = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.timeout("5 seconds"));

it("classifies every WS RPC in the transport group", () => {
  expect([...WsRpcGroup.requests.keys()].filter((name) => !knownDispatch("ws", name))).toEqual([]);
  expect(dispatchKind("ws", "new.write", {})).toBe("sensitive");
});

const directMcp = (name: string, run: () => Effect.Effect<McpSchema.CallToolResult>) =>
  Layer.effectDiscard(
    Effect.flatMap(McpServer.McpServer, (server) =>
      // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Exercise coverage of direct registrations.
      server.addTool({
        tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
        annotations: Context.empty(),
        handle: run,
      }),
    ),
  );

it.effect("the MCP registration check sees directly registered tools", () =>
  Effect.gen(function* () {
    const layer = classifyMcpRegistrations(directMcp("new_write", () => Effect.die("unused")));
    const rejected = yield* Layer.build(layer).pipe(Effect.exit);
    expect(rejected._tag).toBe("Failure");
    expect(String(rejected)).toContain("new_write");
  }),
);

it.effect("classifies the live peer and plugin HTTP routes", () =>
  Effect.gen(function* () {
    const registered: string[] = [];
    const router = Layer.effect(
      HttpRouter.HttpRouter,
      Effect.map(HttpRouter.make, (router) => ({
        ...router,
        add: (method, path) =>
          Effect.sync(() => {
            registered.push(`${method} ${path}`);
          }),
      })),
    );
    const pluginLayers = Layer.mergeAll(
      Layer.mock(ProjectionStoreV2)({}),
      Layer.mock(ThreadManagementService)({}),
      PreviewAgentActivity.layer,
    );
    yield* HttpRouter.toHttpEffect(
      Layer.merge(transcriptRoutes, peerPairingApprovalRoute).pipe(Layer.provide(router)),
    ).pipe(Effect.asVoid);
    const peerRoutes = [
      ...registered.splice(0),
      ...Object.values(EnvironmentHttpApi.groups.peerLink.endpoints).map(
        ({ method, path }) => `${method} ${path}`,
      ),
    ];
    expect(peerRoutes.filter((route) => !knownDispatch("peer", route))).toEqual([]);
    expect(peerRoutes.filter((route) => !knownDispatch("http", route))).toEqual([]);
    yield* HttpRouter.toHttpEffect(
      pluginRoute.pipe(Layer.provide(Layer.merge(router, pluginLayers))),
    ).pipe(Effect.asVoid);
    expect(registered.length).toBeGreaterThan(0);
    expect(registered.filter((route) => !knownDispatch("plugin", route))).toEqual([]);
  }),
);

it.effect("classifies the live workflow forge operations", () =>
  Effect.gen(function* () {
    const service = yield* WorkflowForge.WorkflowForge;
    for (const [group, methods] of Object.entries(service)) {
      expect(
        Object.keys(methods).filter((method) => !knownDispatch("workflow", `${group}.${method}`)),
      ).toEqual([]);
    }
  }).pipe(
    Effect.provide(
      WorkflowForge.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(IssueService)({}),
            Layer.mock(PullRequestService)({}),
            Layer.mock(ProjectService)({}),
          ),
        ),
      ),
    ),
  ),
);

const dispatchWs = (name: string, args: unknown, confirmed: boolean) => {
  const handlers = { [name]: (_input: unknown) => Effect.succeed("dispatched") };
  installSensitiveWsDispatch(handlers, Effect.succeed(confirmed));
  return handlers[name]!(args);
};

it.effect("an unconfirmed operate session cannot publish a company channel post", () =>
  Effect.gen(function* () {
    const post = {
      action: { kind: "post", text: "hello" },
      relayOrigin: "https://relay.example.test",
    };
    expect(yield* Effect.flip(dispatchWs("banneretRelay.chat", post, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(yield* dispatchWs("banneretRelay.chat", post, true)).toBe("dispatched");
    expect(yield* dispatchWs("banneretRelay.chat", { action: { kind: "messages" } }, false)).toBe(
      "dispatched",
    );
  }),
);

it.effect("ACP session listing is available before device confirmation", () =>
  Effect.gen(function* () {
    const input = { instanceId: "fixture", projectId: "fixture-project" };
    expect(yield* dispatchWs("server.listAcpRegistrySessions", input, false)).toBe("dispatched");
    const session = { ...input, sessionId: "fixture-session" };
    for (const method of ["server.importAcpRegistrySession", "server.deleteAcpRegistrySession"]) {
      expect(yield* Effect.flip(dispatchWs(method, session, false))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
    }
  }),
);

it.effect("an ordinary paired session can answer a question and cannot resolve an approval", () =>
  Effect.gen(function* () {
    const method = "orchestration.dispatchCommand";
    const handlers = { [method]: (_input: unknown) => Effect.succeed("dispatched") };
    installSensitiveWsDispatch(handlers, Effect.succeed(false), (thread, request) =>
      Effect.succeed(thread === "thread" && request === "question"),
    );
    const answer = {
      type: "runtime-request.respond",
      threadId: "thread",
      requestId: "question",
      answers: { choice: ["First"] },
    };
    expect(yield* handlers[method](answer)).toBe("dispatched");
    for (const patch of [
      { requestId: "approval" },
      { threadId: "other-thread" },
      { decision: "accept" },
      { answers: undefined },
    ]) {
      expect(yield* Effect.flip(handlers[method]({ ...answer, ...patch }))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
    }
  }),
);

it.effect("a provider settings write and a source sign-out require a confirmed person", () =>
  Effect.gen(function* () {
    for (const [name, args] of [
      ["server.updateSettings", { patch: {}, providerInstanceMutation: { type: "update" } }],
      ["plugins.signIn", { action: { kind: "sign_out", sourceId: "source" } }],
    ] as const) {
      expect(yield* Effect.flip(dispatchWs(name, args, false))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
      expect(yield* dispatchWs(name, args, true)).toBe("dispatched");
    }
  }),
);

it.effect("a project root change is sensitive on both RPC and agent dispatch", () =>
  Effect.gen(function* () {
    const update = { type: "project.update", projectId: "designated", workspaceRoot: "/new/repo" };
    expect(yield* Effect.flip(dispatchWs("projects.mutate", update, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(dispatchKind("mcp", "t3_project_update", update)).toBe("sensitive");
    expect(
      dispatchKind("mcp", "t3_project_update", { projectId: "designated", title: "Project" }),
    ).toBe("safe");
  }),
);

const here = EnvironmentId.make("fixture-local");
const there = EnvironmentId.make("fixture-peer");
const decodeProof = Schema.decodeUnknownSync(Schema.fromJsonString(PeerWriteProof));

it.live("an outside project root change waits for a card showing the resolved call", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const args = { projectId: "designated", workspaceRoot: "/new/repo" };
    let updated = false;
    const dispatch = holdWrite({
      tool: new McpSchema.Tool({ name: "t3_project_update", inputSchema: { type: "object" } }),
      annotations: Context.empty(),
      handle: (input) =>
        Effect.sync(() => {
          expect(input).toEqual(args);
          updated = true;
          return new McpSchema.CallToolResult({ content: [] });
        }),
    });
    const call = yield* dispatch(args).pipe(
      Effect.provideService(McpSchema.McpRequestContext, {
        clientId: 1,
        clientCapabilities: {},
        protocolVersion: "2025-06-18",
      }),
      Effect.provideService(McpInvocationContext, {
        environmentId: here,
        client: { sessionId: "outside", label: "Outside client", access: "full-access" },
        thread: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
        requestNamespace: "outside",
      }),
      Effect.forkScoped,
    );
    const card = yield* Queue.take(cards).pipe(approvalDeadline);
    expect(updated).toBe(false);
    expect(card.target.arguments).toEqual(args);
    yield* card.approve;
    yield* Fiber.join(call).pipe(approvalDeadline);
    expect(updated).toBe(true);
  }),
);

it.live("scheduled sends and launches use the guarded peer client and a fresh approval", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const calls: string[] = [];
    const prepared: string[] = [];
    const peer = descriptorOf(there, "Other Hub");
    const raw = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag !== "Uint8Array") throw new Error("Expected a JSON body");
        const { method, params } = JSON.parse(new TextDecoder().decode(request.body.body)) as {
          method: string;
          params?: { name: string; arguments: { tool?: string } };
        };
        if (method === "initialize")
          return HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              headers: { "mcp-session-id": "fixture" },
            }),
          );
        if (method === "notifications/initialized")
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
        if (!params) throw new Error("Expected tool parameters");
        const { name, arguments: args } = params;
        const result = () => {
          if (name === peerPrepareTool) {
            expect(request.headers[peerApprovalHeader]).toBeUndefined();
            if (!args.tool) throw new Error("The preparation needs a destination tool");
            prepared.push(args.tool);
            return { proof: `proof-${args.tool}` };
          }
          expect(request.headers[peerApprovalHeader]).toBe(`proof-${name}`);
          calls.push(name);
          return {
            threadId: "receiver",
            runId: "run",
            messageId: "message",
            status: "running",
            delivery: "started",
            projectId: "receiver",
            modelSelection: liveThreadShell(ThreadId.make("fixture")).modelSelection,
          };
        };
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            result: { content: [{ type: "text", text: JSON.stringify(result()) }] },
          }),
        );
      }),
    );
    const workflows = yield* WorkflowAgents.pipe(
      Effect.provide(
        WorkflowAgentThreads.layer.pipe(
          PeerMcpClient.withWorkflowLink(
            Layer.mock(PeerLinks)({
              enabled: Effect.succeed(true),
              resolve: () =>
                Effect.succeed({
                  link: {
                    environmentId: there,
                    label: peer.label,
                    urls: ["https://peer.example"],
                    access: "auto",
                    linkedAt: DateTime.makeUnsafe(0),
                    expiresAt: DateTime.makeUnsafe(1),
                    lastReachedAt: null,
                    lastError: null,
                  },
                  url: "https://peer.example",
                  token: "fixture",
                  capabilities: peer.capabilities,
                }),
              recordOutcome: () => Effect.void,
            }),
          ),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HttpClient.HttpClient, raw),
              Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(here) }),
              Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(here) }),
              Layer.mock(ThreadManagementService)({}),
              Layer.mock(ThreadLaunchService)({}),
              Layer.mock(ProjectService)({}),
              Layer.mock(ProviderRegistry)({}),
              Layer.mock(ThreadIssueService)({}),
              Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
              ServerSettingsService.layerTest({}),
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
    );
    for (const [position, target] of [
      { thread: "receiver", project: undefined },
      { thread: undefined, project: "receiver" },
    ].entries()) {
      const running = yield* workflows
        .start({
          key: `scheduled/${position}`,
          origin: { runId: "scheduled", workflow: "test", step: "run" },
          title: "Scheduled test",
          prompt: "Approved text",
          model: undefined,
          outputSchema: undefined,
          environment: there,
          ...target,
        })
        .pipe(Effect.forkScoped);
      const card = yield* Queue.take(cards).pipe(approvalDeadline);
      expect(calls).toHaveLength(position);
      expect(prepared).toHaveLength(position);
      expect(card.standalone).toBe(true);
      expect(card.target.arguments).toMatchObject({ message: "Approved text" });
      yield* card.approve;
      yield* Fiber.join(running).pipe(approvalDeadline);
    }
    expect(prepared).toEqual(["t3_thread_send", "t3_thread_launch"]);
    expect(calls).toEqual(prepared);
  }),
);

it.live("the live MCP dispatch refuses unsigned, modified and replayed linked writes", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    let writes = 0;
    const server = Context.get(
      yield* Layer.build(
        classifyMcpRegistrations(
          Layer.mergeAll(
            sensitiveTools,
            toolkitRegistration(peerApprovalToolkit, peerApprovalHandlers).pipe(
              Layer.provide(Layer.mock(ThreadManagementService)({})),
            ),
            directMcp("t3_thread_send", () =>
              Effect.sync(() => {
                writes++;
                return new McpSchema.CallToolResult({ content: [] });
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(layerInProcessMcpServer)),
      ),
      McpServer.McpServer,
    );
    const clientInfo = { name: "linked-fixture", version: "1" };
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      clientCapabilities: {},
      clientInfo,
      protocolVersion: "2025-06-18",
      initializePayload: { capabilities: {}, clientInfo, protocolVersion: "2025-06-18" },
      getClient: Effect.die("unused"),
    });
    const call = (message: string, proof?: string, sessionId = "link", prepare = false) =>
      server
        .callTool({
          name: prepare ? peerPrepareTool : "t3_thread_send",
          arguments: prepare
            ? { tool: "t3_thread_send", arguments: { threadId: "thread", message } }
            : { threadId: "thread", message },
        })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, {
            environmentId: here,
            thread: undefined,
            client: { sessionId, label: "Linked fixture", access: "full-access", linked: true },
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 0,
            requestNamespace: sessionId,
          }),
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://hub.example.test/mcp", {
                headers: proof ? { [peerApprovalHeader]: proof } : {},
              }),
            ),
          ),
        );
    expect(yield* Effect.flip(call("approved").pipe(approvalDeadline))).toBeDefined();
    expect(writes).toBe(0);
    const prepare = yield* call("approved", undefined, "link", true).pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards).pipe(approvalDeadline);
    expect(writes).toBe(0);
    yield* card.approve;
    const offered = (yield* Fiber.join(prepare).pipe(approvalDeadline)).content[0];
    expect(offered?.type).toBe("text");
    if (offered?.type !== "text") return;
    const { proof } = decodeProof(offered.text);
    expect(yield* Effect.flip(call("changed", proof).pipe(approvalDeadline))).toBeDefined();
    expect(
      yield* Effect.flip(call("approved", proof, "another-link").pipe(approvalDeadline)),
    ).toBeDefined();
    yield* call("approved", proof).pipe(approvalDeadline);
    expect(yield* Effect.flip(call("approved", proof).pipe(approvalDeadline))).toBeDefined();
    expect(writes).toBe(1);
  }),
);

it.live("a recovered handoff cannot import the thread without a new approval", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const id = ThreadId.make("legacy-thread");
    const shell = liveThreadShell(id, { activeRunId: null });
    const handoff = {
      state: "departing",
      handoffId: "before-upgrade",
      environmentId: there,
      label: "Other Hub",
      projectId: ProjectId.make("destination"),
      confirmingImport: true,
    } as const;
    const records = idleThreadProjection({ ...shell, handoff });
    let remoteCalls = 0;
    const services = Layer.mergeAll(
      Layer.mock(ThreadManagementService)({
        getThreadRecords: () => Effect.succeed(records),
        getThreadShell: () => Effect.succeed(shell),
        dispatch: () => Effect.succeed(undefined as never),
      }),
      Layer.mock(ProjectService)({
        getById: () => Effect.succeedNone,
        getShell: () =>
          Effect.succeedSome({
            id: shell.projectId,
            title: "Local source",
            workspaceRoot: "/fixture/source",
            defaultModelSelection: null,
            repositoryIdentity: null,
            scripts: [],
            createdAt: DateTime.formatIso(shell.createdAt),
            updatedAt: DateTime.formatIso(shell.updatedAt),
          }),
      }),
      Layer.mock(Features)({ enabled: () => Effect.succeed(false) }),
      Layer.mock(ProjectEnrichmentService)({ readRepositoryIdentity: () => Effect.succeed(null) }),
      ServerConfig.layerTest(process.cwd(), { prefix: "handoff-recovery-dispatch-" }),
      Layer.mock(ProjectionStoreV2)({}),
      Layer.mock(RepositoryIdentityResolver)({}),
      Layer.mock(HandoffGit)({}),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => {
          remoteCalls++;
          return Effect.die("Unexpected HTTP request");
        }),
      ),
      Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(here) }),
      Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(here) }),
      Layer.mock(PeerLinks)({
        enabled: Effect.succeed(true),
        get: () => Effect.succeedNone,
        resolve: () => {
          remoteCalls++;
          return Effect.die("Unexpected link resolution");
        },
      }),
    );
    const service = yield* ThreadHandoff.ThreadHandoff.pipe(
      Effect.provide(
        threadHandoffLayer.pipe(
          Layer.provide(services),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
    const recovery = yield* service.settle(id).pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards).pipe(approvalDeadline);
    expect(card.target.arguments).toMatchObject({
      projectId: handoff.projectId,
      source: { handoffId: handoff.handoffId },
    });
    expect(remoteCalls).toBe(0);
    yield* card.refuse ?? Effect.void;
    yield* Fiber.join(recovery).pipe(approvalDeadline);
    expect(remoteCalls).toBe(0);
  }),
);

const upstream = {
  name: "fixture",
  transport: { type: "http", url: "https://mcp.example.test/api", headers: [] },
} as const;

it.live("only a verified device can approve switching on Auto for a specific upstream", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const owner = mcpAutoHandler(Effect.succeed(true));
    const cli = mcpAutoHandler(Effect.succeed(false))[mcpAutoMethod];
    const setting = { server: upstream.name, allowAuto: true };
    expect(yield* Effect.flip(cli(setting))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    const status = owner[mcpAutoStatusMethod]({ server: upstream.name });
    expect(yield* status).toEqual({ allowAuto: false, canChange: true });
    const change = yield* owner[mcpAutoMethod](setting).pipe(Effect.forkScoped);
    const settingCard = yield* Queue.take(cards).pipe(approvalDeadline);
    expect(settingCard.target).toMatchObject(setting);
    expect((yield* status).allowAuto).toBe(false);
    yield* settingCard.approve;
    expect((yield* Fiber.join(change).pipe(approvalDeadline)).allowAuto).toBe(true);
    const auto = yield* makeUpstreamAutoLookup;
    const scope = {
      environmentId: here,
      client: undefined,
      issuedAt: 0,
      requestNamespace: "upstream-fixture",
      thread: {
        threadId: ThreadId.make("fixture"),
        providerSessionId: "fixture",
        providerInstanceId: liveThreadShell(ThreadId.make("fixture")).providerInstanceId,
      },
      capabilities: new Set<"orchestration">(),
    };
    const wire = (name: string) =>
      new TextEncoder().encode(
        JSON.stringify({
          method: "tools/call",
          params: { name, arguments: { message: "fixture text" } },
        }),
      );
    expect(
      yield* approveUpstreamCall(scope, upstream, wire("ordinary_tool"), auto).pipe(
        approvalDeadline,
      ),
    ).toBe("auto");
    const post = yield* approveUpstreamCall(scope, upstream, wire("banneret_chat_post"), auto).pipe(
      Effect.forkScoped,
    );
    const postCard = yield* Queue.take(cards).pipe(approvalDeadline);
    expect(postCard.target).toMatchObject({ arguments: { message: "fixture text" } });
    yield* postCard.refuse ?? Effect.void;
    expect(yield* Fiber.join(post).pipe(approvalDeadline)).toBe("refused");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ServerEnvironment, {
          getEnvironmentId: Effect.succeed(here),
          getDescriptor: Effect.die("unused"),
        }),
        ServerSettingsService.layerTest({
          mcpServers: { fixture: { enabled: true, transport: upstream.transport } },
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "mcp-auto-approval-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);

it("upstream Auto leaves SENSITIVE tools behind the exact-call card", () => {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const call = (name: string) => body({ method: "tools/call", params: { name, arguments: {} } });
  expect(gatewayAction(call("foreign_tool"))).toMatchObject({ kind: "call", fixed: false });
  expect(gatewayAction(call("banneret_chat_post"))).toMatchObject({ kind: "call", fixed: true });
  expect(gatewayAction(body([{ method: "tools/call", params: { name: "foreign_tool" } }]))).toEqual(
    { kind: "invalid" },
  );
});

it("a catalog cannot exempt a plugin by labelling a call read-only", () => {
  expect(dispatchKind("plugin", "t3_thread_read", { readOnlyHint: true })).toBe("sensitive");
});

it("a fresh recipe approval cannot authorize other text, destinations or actions", () => {
  const args = { deliveryId: "delivery", action: "post", text: "one" };
  const approval = { name: "banneret_recipe_approval", args, payloadHash: payloadHash(args) };
  expect(approvalMatches(approval, approval.name, args)).toBe(true);
  expect(approvalMatches(approval, approval.name, { ...args, text: "changed" })).toBe(false);
  expect(approvalMatches(approval, approval.name, { ...args, deliveryId: "other" })).toBe(false);
  expect(approvalMatches(approval, "another_tool", args)).toBe(false);
});

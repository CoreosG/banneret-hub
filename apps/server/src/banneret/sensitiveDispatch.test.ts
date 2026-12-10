import { expect, it } from "@effect/vitest";
import {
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
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpServerRequest } from "effect/http";
import { ServerEnvironment, ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { IssueService } from "../issue/IssueService.ts";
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
import { PeerMcpClient as PeerMcpService } from "../peer/PeerMcpClient.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import * as WorkflowAgentThreads from "../workflows/WorkflowAgentThreads.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import { classifyMcpRegistrations, sensitiveTools } from "./agents/mcp.ts";
import { holdWrite } from "./plugins/approvals.ts";
import { policyTargetOf } from "./workspacePolicy.ts";
import { installSensitiveWsDispatch } from "./chat/recipeSetupWs.ts";
import { reportUpstreamReply } from "./upstreamApprovalReply.ts";
import {
  peerApprovalHeader,
  peerApprovalNeeded,
  peerApprovalHandlers,
  peerApprovalToolkit,
  peerPrepareTool,
  PeerWriteProof,
} from "./peerApproval.ts";
import { PeerMcpClient } from "./layers.ts";
import { Features } from "./Features.ts";
import { threadHandoffLayer } from "./handoffGuard.ts";
import {
  makeSensitiveCompletion,
  registerSensitiveCards,
  requestSensitiveDispatch,
  type SensitiveCard,
} from "./sensitiveCards.ts";
import {
  approvalMatches,
  dispatchKind,
  knownDispatch,
  payloadHash,
  sensitiveAction,
} from "./sensitiveActions.ts";
import { mcpSensitive } from "./dispatchCatalog.ts";
import {
  approveUpstreamCall,
  gatewayAction,
  makeUpstreamAutoLookup,
  mcpAutoHandler,
} from "./upstreamMcpApproval.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: true,
  deviceConfirmation: true,
  personAuthority: true,
}));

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
  }).pipe(withCompanyPolicy),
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
    withCompanyPolicy,
  ),
);

const dispatchWs = (name: string, args: unknown, confirmed: boolean) => {
  const handlers = { [name]: (_input: unknown) => Effect.succeed("dispatched") };
  installSensitiveWsDispatch(handlers, Effect.succeed(confirmed), undefined, "Fixture Mac");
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
      message: expect.stringMatching(
        /Fixture Mac.*Settings → Sharing & access → Paired devices to confirm/,
      ),
    });
    expect(yield* dispatchWs("banneretRelay.chat", post, true)).toBe("dispatched");
    expect(
      yield* dispatchWs(
        "banneretRelay.chat",
        {
          ...post,
          relayOrigin: "https://other.example.test",
        },
        false,
      ),
    ).toBe("dispatched");
    expect(yield* dispatchWs("banneretRelay.chat", { action: { kind: "messages" } }, false)).toBe(
      "dispatched",
    );
  }).pipe(
    Effect.provideService(WorkspacePolicySource, ({ relayOrigin }) =>
      relayOrigin === "https://relay.example.test" ? { personAuthority: true } : undefined,
    ),
  ),
);

it.effect("an unconfirmed operate session can read a Team person but not wake them", () =>
  Effect.gen(function* () {
    const method = "server.banneretTeamPerson";
    const relayOrigin = "https://relay.example.test";
    const wake = { relayOrigin, action: { kind: "wake", personId: "u_ada", key: "k_1" } };
    expect(yield* Effect.flip(dispatchWs(method, wake, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(yield* dispatchWs(method, wake, true)).toBe("dispatched");
    expect(
      yield* dispatchWs(
        method,
        { relayOrigin, action: { kind: "read", personId: "u_ada" } },
        false,
      ),
    ).toBe("dispatched");
  }).pipe(Effect.provideService(WorkspacePolicySource, () => ({ personAuthority: true }))),
);

it.effect("ACP session management requires confirmation even when listing", () =>
  Effect.gen(function* () {
    const input = { instanceId: "fixture", projectId: "fixture-project" };
    const session = { ...input, sessionId: "fixture-session" };
    for (const method of [
      "server.listAcpRegistrySessions",
      "server.importAcpRegistrySession",
      "server.deleteAcpRegistrySession",
    ]) {
      expect(yield* Effect.flip(dispatchWs(method, session, false))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
      expect(yield* dispatchWs(method, session, true)).toBe("dispatched");
    }
  }).pipe(withCompanyPolicy),
);

it.effect("unconfirmed sessions cannot supply a project's host scripts over WebSocket", () =>
  Effect.gen(function* () {
    for (const type of ["project.create", "project.update"]) {
      const input = { type, scripts: [{ command: "true", runOnWorktreeCreate: true }] };
      expect(yield* Effect.flip(dispatchWs("projects.mutate", input, false))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
      expect(yield* dispatchWs("projects.mutate", input, true)).toBe("dispatched");
    }
  }).pipe(withCompanyPolicy),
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
  }).pipe(withCompanyPolicy),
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
  }).pipe(withCompanyPolicy),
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
  }).pipe(withCompanyPolicy),
);

const here = EnvironmentId.make("fixture-local");
const there = EnvironmentId.make("fixture-peer");
const decodeProof = Schema.decodeUnknownSync(Schema.fromJsonString(PeerWriteProof));

it("keeps the fixed fresh-approval MCP tools explicit", () => {
  expect([...mcpSensitive].sort()).toEqual([
    "banneret_chat_post",
    "banneret_chat_reply",
    "banneret_pause",
    "banneret_sandbox_change_files",
    "request_secret",
    "t3_environment_preferences_update",
    "t3_environment_unlink",
    "t3_linked_organization",
    "t3_mcp_server_update",
    "t3_thread_handoff",
    "t3_thread_import",
  ]);
  for (const [name, args, remote] of [
    ["banneret_orchestrator", { action: "set" }, false],
    ["banneret_orchestrator", { action: "clear" }, false],
    ["banneret_recipe_approval", { action: "post" }, false],
    ["banneret_thread_move", { action: "move" }, true],
    ["t3_project_delete", {}, true],
    ["t3_project_create", { scripts: [{ command: "build" }] }, false],
    ["t3_project_update", { workspaceRoot: "/changed" }, false],
  ] as const) {
    expect(sensitiveAction({ name, args, remote }), name).toBe(true);
  }
  for (const name of ["cross-workspace.grant", "cross-workspace.revoke"])
    expect(sensitiveAction({ name, args: {} }), name).toBe(true);
});

it.effect("an approval wait expires after ten minutes and a late click cannot run it", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const waiting = yield* requestSensitiveDispatch(here, {
      surface: "mcp",
      name: "banneret_chat_post",
      title: "Post to company chat",
      target: { text: "Waiting" },
    }).pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards);
    yield* TestClock.adjust(599_000);
    expect(yield* card.stillCurrent!).toBe(true);
    yield* TestClock.adjust("1 second");
    const failure = yield* Effect.flip(Fiber.join(waiting));
    expect(failure.message).toBe("Waiting for approval timed out after 10 minutes.");
    expect(yield* card.approve).toBe(false);
    expect(yield* card.waitEnded!).toBe(failure.message);
  }).pipe(withCompanyPolicy),
);

it.live("ordinary own-link MCP calls skip the approval machine at the source", () =>
  Effect.gen(function* () {
    yield* registerSensitiveCards(here, () => Effect.die("Unexpected approval"));
    for (const name of [
      "t3_thread_send",
      "t3_thread_read",
      "t3_thread_wait",
      "delegate_task",
      "t3_thread_launch",
    ]) {
      const args =
        name === "delegate_task" ? { target: { environmentId: there } } : { environmentId: there };
      const result = new McpSchema.CallToolResult({ content: [{ type: "text", text: name }] });
      const dispatch = holdWrite({
        tool: new McpSchema.Tool({
          name,
          inputSchema: { type: "object" },
          annotations: { destructiveHint: name === "delegate_task" },
        }),
        annotations: Context.empty(),
        handle: (input) =>
          Effect.sync(() => {
            expect(input).toEqual(args);
            return result;
          }),
      });
      expect(
        yield* dispatch(args).pipe(
          Effect.provideService(McpSchema.McpRequestContext, {
            clientId: 1,
            clientCapabilities: {},
            protocolVersion: "2025-06-18",
          }),
          Effect.provideService(McpInvocationContext, {
            environmentId: here,
            thread: {
              threadId: ThreadId.make("fixture"),
              providerInstanceId: liveThreadShell(ThreadId.make("fixture")).providerInstanceId,
              providerSessionId: "fixture",
            },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 0,
            requestNamespace: "fixture",
          }),
        ),
      ).toEqual(result);
    }
  }).pipe(withCompanyPolicy),
);

it.live.each([
  {
    name: "t3_project_update",
    args: { projectId: "designated", workspaceRoot: "/new/repo" },
    failure: null,
  },
  {
    name: "t3_project_delete",
    args: { projectId: "designated" },
    failure: "Project settings changed.",
  },
])("an outside $name card waits and records the result", ({ name, args, failure }) =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    let updated = false;
    const dispatch = holdWrite({
      tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
      annotations: Context.empty(),
      handle: (input) =>
        Effect.sync(() => {
          expect(input).toEqual(args);
          updated = true;
          return new McpSchema.CallToolResult(
            failure === null
              ? { content: [] }
              : {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ code: "capability_denied", message: failure }),
                    },
                  ],
                },
          );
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
    expect(yield* card.completion!.pipe(approvalDeadline)).toBe(failure);
  }).pipe(withCompanyPolicy),
);

it.effect(
  "an upstream completion follows its matching JSON-RPC result without copying reply secrets",
  () =>
    Effect.gen(function* () {
      const request = HttpClientRequest.post("https://mcp.example.test");
      for (const { body, type, reason } of [
        {
          body: JSON.stringify({ id: 2, result: { content: [] } }),
          type: "application/json",
          reason: null,
        },
        {
          body: JSON.stringify({
            id: 2,
            error: { code: -32602, message: "private upstream header" },
          }),
          type: "application/json",
          reason: "The MCP server returned error -32602.",
        },
        {
          body: 'data: {"id":1,"result":{}}\n\ndata: {"id":2,"result":{"isError":true}}\n\n',
          type: "text/event-stream",
          reason: "The MCP tool reported an error.",
        },
      ]) {
        const outcome = yield* makeSensitiveCompletion;
        const response = HttpClientResponse.fromWeb(
          request,
          new Response(body, {
            headers: { "content-type": type },
          }),
        );
        const observed = reportUpstreamReply(response, 2, outcome.finish);
        const forwarded = yield* observed.stream.pipe(Stream.decodeText, Stream.runCollect);
        expect(forwarded.join("")).toBe(body);
        expect(yield* outcome.completion).toBe(reason);
      }
    }).pipe(withCompanyPolicy),
);

it.live.each([true, false])(
  "a linked machine prepares a write with source approval %s",
  (sourceApproval) =>
    Effect.gen(function* () {
      const cards = yield* Queue.unbounded<SensitiveCard>();
      yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
      const peer = descriptorOf(there, "Fixture Mac");
      const link = {
        environmentId: there,
        label: peer.label,
        urls: ["https://peer.example"],
        access: "auto" as const,
        linkedAt: DateTime.makeUnsafe(0),
        expiresAt: DateTime.makeUnsafe(1),
        lastReachedAt: null,
        lastError: null,
      };
      const calls: string[] = [];
      const raw = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag !== "Uint8Array") throw new Error("Expected a JSON body");
          const { method, params } = JSON.parse(new TextDecoder().decode(request.body.body)) as {
            method: string;
            params?: { name: string };
          };
          if (params?.name) calls.push(params.name);
          const response =
            method === "initialize"
              ? new Response(null, { headers: { "mcp-session-id": "fixture" } })
              : method === "notifications/initialized"
                ? new Response(null, { status: 202 })
                : params?.name === peerPrepareTool
                  ? Response.json({
                      result: { content: [{ type: "text", text: '{"proof":"fixture"}' }] },
                    })
                  : request.headers[peerApprovalHeader] === undefined
                    ? Response.json({ error: { code: -32602, message: peerApprovalNeeded } })
                    : Response.json({ code: "device_unconfirmed" }, { status: 403 });
          return HttpClientResponse.fromWeb(request, response);
        }),
      );
      const peerLayer = PeerMcpClient.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HttpClient.HttpClient, raw),
            Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(here) }),
            Layer.mock(ServerEnvironment)({
              getEnvironmentId: Effect.succeed(here),
              getDescriptor: Effect.succeed(descriptorOf(here, "Here")),
            }),
            Layer.mock(PeerLinks)({
              get: () => Effect.succeedSome(link),
              resolve: () =>
                Effect.succeed({
                  link,
                  url: "https://peer.example",
                  token: "fixture",
                  capabilities: peer.capabilities,
                }),
              recordOutcome: () => Effect.void,
            }),
          ),
        ),
      );
      const call = yield* PeerMcpService.pipe(
        Effect.flatMap((client) =>
          client.call({
            environmentId: there,
            tool: "t3_project_delete",
            arguments: { projectId: "fixture-project" },
            limits: { runtimeMode: "full-access", interactionMode: "default" },
            success: Schema.Struct({}),
          }),
        ),
        Effect.provide(peerLayer),
        Effect.forkScoped,
      );
      const card = sourceApproval ? yield* Queue.take(cards).pipe(approvalDeadline) : undefined;
      if (card) expect(yield* card.approve).toBe(true);
      const refused = yield* Effect.flip(Fiber.join(call)).pipe(approvalDeadline);
      expect({ calls, message: refused.message, code: refused.code }).toEqual({
        calls: [
          ...(sourceApproval ? [] : ["t3_project_delete"]),
          peerPrepareTool,
          "t3_project_delete",
        ],
        code: "capability_denied",
        message: expect.stringMatching(
          /Fixture Mac.*Settings → Sharing & access → Paired devices to confirm/,
        ),
      });
      if (card) expect(yield* card.completion!).toBe(refused.message);
      expect(yield* Queue.size(cards)).toBe(0);
    }).pipe(
      Effect.provideService(WorkspacePolicySource, ({ environmentId }) =>
        sourceApproval && environmentId === here ? { approvals: true } : undefined,
      ),
    ),
);

it.live("scheduled sends and launches use an existing peer link without a fresh approval", () =>
  Effect.gen(function* () {
    yield* registerSensitiveCards(here, () => Effect.die("Unexpected approval"));
    const calls: string[] = [];
    const peer = descriptorOf(there, "Other Hub");
    const raw = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag !== "Uint8Array") throw new Error("Expected a JSON body");
        const { method, params } = JSON.parse(new TextDecoder().decode(request.body.body)) as {
          method: string;
          params?: { name: string; arguments: { message?: string } };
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
          expect(request.headers[peerApprovalHeader]).toBeUndefined();
          expect(args.message).toBe("Scheduled text");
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
              Layer.mock(ServerEnvironment)({
                getEnvironmentId: Effect.succeed(here),
                getDescriptor: Effect.succeed(descriptorOf(here, "Here")),
              }),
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
      yield* workflows
        .start({
          key: `scheduled/${position}`,
          origin: { runId: "scheduled", workflow: "test", step: "run" },
          title: "Scheduled test",
          prompt: "Scheduled text",
          model: undefined,
          outputSchema: undefined,
          environment: there,
          ...target,
        })
        .pipe(approvalDeadline);
    }
    expect(calls).toEqual(["t3_thread_send", "t3_thread_launch"]);
  }).pipe(withCompanyPolicy),
);

it.live("the receiving MCP server admits ordinary sends and protects a linked thread move", () =>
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
              Effect.succeed(new McpSchema.CallToolResult({ content: [] })),
            ),
            directMcp("t3_thread_import", () =>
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
    const call = (
      message: string,
      proof?: string,
      sessionId = "link",
      tool = "t3_thread_import",
      prepare = false,
      access: "full-access" | "read-only" = "full-access",
    ) =>
      server
        .callTool({
          name: prepare ? peerPrepareTool : tool,
          arguments: prepare
            ? { tool, arguments: { threadId: "thread", message } }
            : { threadId: "thread", message },
        })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, {
            environmentId: here,
            thread: undefined,
            client: { sessionId, label: "Linked fixture", access, linked: true },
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
    expect((yield* call("message", undefined, "link", "t3_thread_send")).isError).not.toBe(true);
    expect(
      yield* Effect.flip(call("message", undefined, "link", "t3_thread_send", false, "read-only")),
    ).toBeDefined();
    expect(yield* Effect.flip(call("approved").pipe(approvalDeadline))).toMatchObject({
      message: peerApprovalNeeded,
    });
    expect(writes).toBe(0);
    const prepare = yield* call("approved", undefined, "link", "t3_thread_import", true).pipe(
      Effect.forkScoped,
    );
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

    const policyOff = Effect.provideService(WorkspacePolicySource, () => undefined);
    expect((yield* call("unheld").pipe(policyOff)).isError).not.toBe(true);
    expect(writes).toBe(2);
    expect(
      yield* Effect.flip(
        call("blocked", undefined, "link", "t3_thread_import", false, "read-only").pipe(policyOff),
      ),
    ).toBeDefined();
    expect(yield* Queue.size(cards)).toBe(0);
  }).pipe(
    Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
      threadId === "thread" ? { approvals: true } : undefined,
    ),
  ),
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
      Layer.mock(TaskFolders.TaskFolders)({ find: () => Effect.succeed(null) }),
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
  }).pipe(withCompanyPolicy),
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
    expect(yield* settingCard.completion!.pipe(approvalDeadline)).toBeNull();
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
    withCompanyPolicy,
  ),
);

it("upstream Auto leaves SENSITIVE tools behind the exact-call card", () => {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const call = (name: string) => body({ method: "tools/call", params: { name, arguments: {} } });
  expect(gatewayAction(body({ jsonrpc: "2.0", id: 8, result: { approved: true } }))).toEqual({
    kind: "read",
  });
  expect(
    gatewayAction(body({ jsonrpc: "2.0", id: 8, error: { code: -32602, message: "Invalid" } })),
  ).toEqual({
    kind: "read",
  });
  expect(gatewayAction(body({ jsonrpc: "2.0", method: "notifications/progress" }))).toEqual({
    kind: "read",
  });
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

it.effect("resolves WebSocket person authority for the actual project target", () =>
  Effect.gen(function* () {
    const update = { type: "project.update", workspaceRoot: "/other/root" };
    expect(
      yield* dispatchWs("projects.mutate", { ...update, projectId: "personal-project" }, false),
    ).toBe("dispatched");
    const managed = { ...update, projectId: "company-project" };
    expect(yield* Effect.flip(dispatchWs("projects.mutate", managed, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(yield* dispatchWs("projects.mutate", managed, true)).toBe("dispatched");
    expect(policyTargetOf({ workspaceId: "company" })).toEqual({ workspaceId: "company" });
  }).pipe(
    Effect.provideService(WorkspacePolicySource, (target) =>
      target.projectId === "company-project" || target.workspaceId === "company"
        ? { personAuthority: true }
        : undefined,
    ),
  ),
);

it.effect("runs registered WebSocket writes without extra confirmation", () =>
  Effect.gen(function* () {
    expect(
      yield* dispatchWs(
        "projects.mutate",
        {
          type: "project.update",
          workspaceRoot: "/other/root",
        },
        false,
      ),
    ).toBe("dispatched");
    expect(yield* Effect.exit(dispatchWs("new.unknownWrite", {}, true))).toMatchObject({
      _tag: "Failure",
    });
  }),
);

it.effect("runs an ordinary Hub write and an upstream tool without asking for approval", () =>
  Effect.gen(function* () {
    yield* registerSensitiveCards(here, () => Effect.die("Unexpected approval"));
    const scope = {
      environmentId: here,
      client: undefined,
      issuedAt: 0,
      requestNamespace: "policy-fixture",
      thread: {
        threadId: ThreadId.make("fixture"),
        providerSessionId: "fixture",
        providerInstanceId: liveThreadShell(ThreadId.make("fixture")).providerInstanceId,
      },
      capabilities: new Set<"orchestration">(),
    };
    let dispatched = 0;
    const call = holdWrite({
      tool: new McpSchema.Tool({ name: "banneret_chat_post", inputSchema: { type: "object" } }),
      annotations: Context.empty(),
      handle: () =>
        Effect.sync(() => {
          dispatched++;
          return new McpSchema.CallToolResult({ content: [] });
        }),
    });
    yield* call({ text: "post" }).pipe(
      Effect.provideService(McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpRequestContext, {
        clientId: 1,
        clientCapabilities: {},
        protocolVersion: "2025-06-18",
      }),
    );
    expect(dispatched).toBe(1);
    const body = new TextEncoder().encode(
      JSON.stringify({
        method: "tools/call",
        params: { name: "banneret_chat_post", arguments: { text: "post" } },
      }),
    );
    expect(
      yield* approveUpstreamCall(scope, upstream, body, () => Effect.die("Unexpected Auto lookup")),
    ).toBe("auto");
    expect(
      yield* approveUpstreamCall(scope, upstream, new TextEncoder().encode("[]"), () =>
        Effect.die("Unexpected Auto lookup"),
      ),
    ).toBe("auto");
  }),
);

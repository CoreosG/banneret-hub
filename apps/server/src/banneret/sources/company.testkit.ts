// What the company source tests share: a joined Enterprise thread behind the Hub's plugin proxy. The
// layers carry no relay feed, as the layer that issues a thread's MCP set carries none in the real server.

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type BanneretFeaturePolicy,
  type ElsewhereOwners,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import { layerMemory } from "../../persistence/Sqlite.ts";
import type { McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as Activity from "../../preview/PreviewAgentActivity.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { approvalLifecycle, approvalMachine } from "../plugins/approvals.ts";
import { pluginRoute } from "../plugins/proxy.ts";
import { McpSessionRegistry } from "../plugins/session.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { sandboxPolicyFixture } from "../lease/leaseTracker.testkit.ts";
import {
  BanneretEnrolment,
  enterpriseWorkspaceId,
  relayHash,
  type RelayEnrolment,
} from "../relay/Enrolment.ts";
import { layer as featureLayer } from "../Features.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";
import { writeSavedOwnership, type SavedSource } from "./ownership.ts";

export const environmentId = EnvironmentId.make("sources-test");
const providerInstanceId = ProviderInstanceId.make("codex");
export const ORIGIN = "https://relay.example.test";
/** The run the thread is in; a test moves it to start the next turn. */
let run = RunId.make("turn-1");
/** What the enrolment says about the company's feature policy; `makeHub` clears it. */
let policy: { featurePolicy?: BanneretFeaturePolicy; damagedJoin?: boolean } = {};
export const companyPolicy = (next: typeof policy) =>
  Effect.sync(() => {
    policy = next;
  });
export const nextApproval = (approvals: Effect.Success<ReturnType<typeof approvalMachine>>) =>
  approvals.updates.pipe(
    Stream.mapEffect(() => approvals.list()),
    Stream.filter((rows) => rows.length > 0),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.map((rows) => rows[0]!),
    Effect.timeout("5 seconds"),
  );

export const startTurn = (name: string) => {
  run = RunId.make(name);
};

export const shellOf = (id: ThreadId) => ({ ...liveThreadShell(id), activeRunId: run });

const layersFor = (threadId: ThreadId, relay: Partial<RelayEnrolment>, rootThreadId = threadId) =>
  Layer.mergeAll(
    layerMemory,
    Activity.layer,
    Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environmentId) }),
    Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
    Layer.mock(ProjectionStoreV2)({
      getThreadShell: () => Effect.sync(() => shellOf(threadId)),
      getThread: () =>
        Effect.sync(() => {
          const { thread } = idleThreadProjection(shellOf(threadId));
          return { ...thread, lineage: { ...thread.lineage, rootThreadId } };
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: () => Effect.sync(() => shellOf(threadId)),
      getThreadRecords: () => Effect.sync(() => idleThreadProjection(shellOf(threadId))),
    }),
    Layer.mock(ProjectService)({
      getShell: () =>
        Effect.succeedSome({
          workspaceRoot: "/project",
          repositoryIdentity: null,
        } as OrchestrationProjectShell),
    }),
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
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
    Layer.succeed(BanneretEnrolment, {
      ...BanneretEnrolment.defaultValue(),
      unreadableWorkspaces: Effect.sync(() =>
        policy.damagedJoin ? [enterpriseWorkspaceId(ORIGIN)] : [],
      ),
      // A joined company always has its relay; admission reads the sandbox rule from it.
      relay: () =>
        Effect.succeed({ ...sandboxPolicyFixture(), ...relay } as unknown as RelayEnrolment),
      status: () =>
        Effect.sync(() => ({
          ...(policy.featurePolicy !== undefined && { featurePolicy: policy.featurePolicy }),
          state: "configured" as const,
          workspaceId: "ent-fixture",
          relayOrigin: ORIGIN,
          machineId: "m_1",
          label: "machine-a",
          me: {
            id: "member-a",
            login: "member-a",
            admission: "member" as const,
            role: { id: "staff", name: "Staff" },
            permissions: [],
          },
        })),
    }),
    ServerConfig.layerTest(process.cwd(), { prefix: "sources-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

/** Damages one of the Hub's saved files, so that reading it fails. */
export const breakFile = Effect.fn("Test.breakFile")(function* (
  file: "workspaces" | "company servers" | "orchestrators",
) {
  const path = yield* Path.Path;
  const name = {
    workspaces: "workspaces.json",
    "company servers": path.join("capability-owners", `${relayHash(ORIGIN)}.json`),
    orchestrators: "orchestrators.json",
  }[file];
  yield* (yield* FileSystem.FileSystem).writeFileString(
    path.join(path.dirname(yield* workspacesFilePath), name),
    "{ not json",
  );
});

export const external = (source: string) =>
  ({ owner: "external", source, title: "Example gateway", prefix: "fixture_" }) as const;

export const read = (name: string) => ({ name, annotations: { readOnlyHint: true } });
export const TOOLS = [
  read("fixture_tasks_list_boards"),
  read("fixture_tasks_list_tasks"),
  read("fixture_tasks_read"),
  { name: "fixture_tasks_claim" },
  { name: "fixture_tasks_release" },
  read("fixture_skills_list"),
  read("fixture_skills_get"),
  read("fixture_memory_search"),
  read("memory_person_list"),
  { name: "fixture_memory_person_confirm" },
  read("fixture_deploy_status"),
  { name: "fixture_delete_database" },
];

export function taskToolFixture() {
  const claims = new Map<string, string | undefined>();
  return (name: string, args: { taskId: string; idempotencyKey?: string }) => {
    if (name === "fixture_tasks_claim") claims.set(args.taskId, args.idempotencyKey);
    const claim = claims.get(args.taskId);
    const structuredContent =
      name === "fixture_tasks_read"
        ? {
            task: {
              id: args.taskId,
              title: "Task A",
              ref: {
                tracker: "github",
                host: "github.com",
                scope: "example-org/example-app",
                key: "1",
                url: "https://github.com/example-org/example-app/issues/1",
              },
            },
            ...(claim && { lease: { holder: { login: "member-a" }, state: "active", claim } }),
          }
        : name === "fixture_tasks_claim"
          ? { status: "claimed" }
          : undefined;
    return { content: [{ type: "text", text: "company:" + name }], structuredContent };
  };
}

interface HubInput {
  threadId: ThreadId;
  url: string;
  auth?: SavedSource["auth"];
}

/**
 * Joins an Enterprise workspace whose relay published these owners, and serves the proxy. The test
 * file passes `McpServer.McpServer`: only test files may name it.
 */
export const makeHub = (mcp: typeof McpServer.McpServer) =>
  Effect.fn("Test.hub")(function* (input: HubInput) {
    run = RunId.make("turn-1");
    policy = {};
    yield* put({
      workspaces: [
        {
          id: "ent-fixture",
          name: "Example",
          kind: "enterprise",
          updatedAt: "2026-01-01T00:00:00Z",
          projectKeys: ["path:sources-test:/project"],
          relay: { origin: ORIGIN, displayName: "Example" },
        },
      ],
    });
    const source: SavedSource = {
      id: "fixture-gw",
      title: "Example gateway",
      url: input.url,
      prefix: "fixture_",
      provides: ["tasks", "skills", "memory"],
      auth: input.auth ?? "none",
    };
    /** What the relay feed saves after reading capabilities with these owners. */
    const publish = (owners: ElsewhereOwners | null, named: SavedSource = source) => {
      const external = Object.values(owners ?? {}).some((owner) => owner.owner === "external");
      return writeSavedOwnership(
        ORIGIN,
        owners && { key: `${ORIGIN} m_1`, owners, sources: external ? [named] : [] },
      );
    };
    yield* publish({ tasks: external("fixture-gw"), skills: external("fixture-gw") });

    const activity = yield* Activity.PreviewAgentActivity;
    const endTurn = yield* activity.begin(input.threadId);
    yield* Effect.addFinalizer(() => endTurn);
    yield* HttpRouter.serve(Layer.merge(pluginRoute, approvalLifecycle(mcp)), {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.build);
    const registry = yield* McpSessionRegistry;
    let grant: string | undefined;
    const issue = Effect.gen(function* () {
      const issued = yield* registry.issue({ threadId: input.threadId, providerInstanceId });
      const config = (issued.config as McpProviderSessionConfig).soloPlugins;
      const server = config?.pluginClaude?.["co-fixture-gw"] as
        | { headers?: Record<string, string> }
        | undefined;
      grant = server?.headers?.["x-banneret-grant"];
      return config;
    });
    const http = yield* HttpClient.HttpClient;
    /** Without an id the message is a notification. */
    const post = (method: string, params: object = {}, id: number | null = 2) =>
      http.post("/banneret/plugins/co-fixture-gw", {
        headers: {
          authorization: "Bearer session",
          ...(grant && { "x-banneret-grant": grant }),
          accept: "application/json, text/event-stream",
        },
        body: HttpBody.text(
          JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }),
          "application/json",
        ),
      });
    const rpc = (method: string, params: object = {}) =>
      post(method, params).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({
            status: response.status,
            text,
            json: JSON.parse(text) as {
              result?: { tools?: ReadonlyArray<{ name: string }>; nextCursor?: string };
              error?: { message: string };
            },
          })),
        ),
      );
    return {
      source,
      endTurn,
      issue,
      publish,
      post,
      subscribe: http.get("/banneret/plugins/co-fixture-gw", {
        headers: { authorization: "Bearer session", accept: "text/event-stream" },
      }),
      rpc,
      names: Effect.suspend(() => rpc("tools/list")).pipe(
        Effect.map((reply) => (reply.json.result?.tools ?? []).map((tool) => tool.name)),
      ),
      call: (name: string, args: object = {}) =>
        rpc("tools/call", { name, arguments: args }).pipe(Effect.timeout("8 seconds")),
    };
  });

/** `relay` adds what a test's relay answers. `rootThreadId` makes the thread another's child. */
export const inThread = <A, E, R>(
  threadId: ThreadId,
  body: Effect.Effect<A, E, R>,
  relay: Partial<RelayEnrolment> = {},
  rootThreadId?: ThreadId,
) =>
  body.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        featureLayer.pipe(Layer.provideMerge(layersFor(threadId, relay, rootThreadId))),
        NodeHttpServer.layerTest,
      ),
    ),
  );

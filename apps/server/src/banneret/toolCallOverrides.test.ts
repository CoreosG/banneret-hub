// Over HTTP a call carries the server's own services, so each Hub override is checked through
// the HTTP transport, with those unscoped services in the request.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  CAPABILITIES_PATH,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as WorkflowHandlers from "../mcp/toolkits/workflow/handlers.ts";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import { MilestoneHub } from "../milestones/MilestoneHub.ts";
import * as MilestoneHubLive from "../milestones/MilestoneHub.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { withThreadScope, withUpstreamOverrides } from "./agents/transport.ts";
import { bindLocalThreadCli, threadWorkspaceFlag } from "./localThreadCli.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { recordScratchOwner } from "./ScratchOwnership.ts";
import { put } from "./Workspaces.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";

const company: BanneretWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  relay: { origin: "https://relay.example", displayName: "Company" },
  projectKeys: [],
  updatedAt: "2026-01-01T00:00:00Z",
};
const scratch = ProjectId.make("scratch");
const environmentId = EnvironmentId.make("local");
const ownThread = ThreadId.make("own");
const companyThread = ThreadId.make("company");
const shellOf = (id: ThreadId) => ({ ...liveThreadShell(id), projectId: scratch });
const shells = [ownThread, companyThread].map(shellOf);
/** Threads a thread view hides from everyone else. */
const personaChat = ThreadId.make("persona-chat-00000000-0000-0000-0000-000000000000");
const personaChild = ThreadId.make("persona-child");
const unassigned = ThreadId.make("unassigned");
const hidden = [
  shellOf(personaChat),
  {
    ...shellOf(personaChild),
    lineage: { ...shellOf(personaChild).lineage, rootThreadId: personaChat },
  },
  shellOf(unassigned),
];
/** A thread the company thread delegated, in its own workspace. */
const companyChild = ThreadId.make("company-child");
const everyShell = [...shells, ...hidden, shellOf(companyChild)];

const caller = (over: Partial<McpInvocationScope>): McpInvocationScope => ({
  environmentId,
  capabilities: new Set(["orchestration"] as const),
  issuedAt: 0,
  requestNamespace: "test",
  thread: undefined,
  client: undefined,
  ...over,
});
const threadCaller = (threadId: ThreadId) =>
  caller({
    thread: {
      threadId,
      providerSessionId: "provider-session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
  });
/** A signed-in client with no thread: it reaches the Default workspace only. */
const client = caller({
  client: { sessionId: "cli", label: "A client", access: "full-access" },
});

/** The company's relay, answering that this machine's owner is a member. */
const me = {
  id: "owner",
  login: "owner",
  role: { id: "founder", name: "Founder" },
  admission: "member",
  permissions: [],
} as const;
const memberRelay = {
  status: Effect.succeed({
    state: "configured",
    health: "healthy",
    workspaceId: company.id,
    relayOrigin: "https://relay.example",
    machineId: "machine",
    me,
  }),
  signedGet: (target: string) =>
    Effect.succeed({
      status: 200,
      etag: undefined,
      bytes: new Uint8Array(),
      body: target === CAPABILITIES_PATH ? { me } : {},
    }),
} as unknown as RelayEnrolment;

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tool-call-overrides-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(id === scratch),
    }),
  ),
);

/** What reached the unscoped services, which a refused call must leave empty. */
const makeServices = ({ member = true }: { readonly member?: boolean } = {}) => {
  const ran: string[] = [];
  const forwarded: string[] = [];
  const dispatched: string[] = [];
  const changed: string[] = [];
  const layer = Layer.mergeAll(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(everyShell.find((shell) => shell.id === id) ?? null),
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: shells,
          archivedThreads: [],
        }),
      getThreadRecords: (id) =>
        Effect.succeed({ thread: everyShell.find((shell) => shell.id === id)!, runs: [] } as never),
      getProjectThreadRecords: (input) =>
        Effect.succeed({
          thread: everyShell.find((shell) => shell.id === input.threadId)!,
          runtimeRequests: [{ id: "question", kind: "user_input", status: "pending" }],
          turnItems: [{ type: "user_input_request", requestId: "question", questions: [] }],
        } as never),
      dispatch: (command) =>
        Effect.sync(() => {
          dispatched.push(command.type);
          return { sequence: 0 } as never;
        }),
    }),
    Layer.mock(OrchestratorV2)({
      getThreadRecords: () => Effect.succeed({ thread: { guestShare: null } } as never),
    }),
    Layer.mock(BanneretEnrolment)({
      relay: () => Effect.succeed(member ? memberRelay : undefined),
    }),
    Layer.mock(ThreadSearch)({}),
    Layer.mock(ThreadImportService)({}),
    Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) }),
    Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
    Layer.mock(ScheduledTaskService)({
      list: () =>
        Effect.succeed({
          tasks: shells.map((shell) => ({
            id: `${shell.id}-task`,
            threadId: shell.id,
            projectId: shell.projectId,
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
          })),
        } as never),
      upsert: ({ id }) =>
        Effect.sync(() => {
          changed.push(`rewrite ${id}`);
          // What a rewrite answers with is not under test.
          return { task: {} } as never;
        }),
      delete: ({ id }) =>
        Effect.sync(() => {
          changed.push(`delete ${id}`);
          return { id } as never;
        }),
      runNow: ({ id }) =>
        Effect.sync(() => {
          ran.push(id);
          return {
            task: { id, lastRunStatus: "never", lastRunError: null, runCount: 1, nextRunAt: null },
            threadId: null,
          } as never;
        }),
    }),
    Layer.mock(Workflows.Workflows)({
      get: (runId) =>
        Effect.succeed({
          run: { runId },
          steps: [{ threadId: runId.replace(/-run$/, "") }],
          references: [],
        } as never),
      signal: (address) =>
        Effect.sync(() => {
          ran.push("runId" in address ? address.runId : "channel");
          return "delivered" as const;
        }),
    }),
    Layer.mock(PeerForwarding)({
      call: ((_scope: unknown, tool: { readonly name: string }) =>
        Effect.sync(() => {
          forwarded.push(tool.name);
          return { threadId: "remote-thread", projectId: "remote-project" };
        })) as PeerForwarding["Service"]["call"],
    }),
    MilestoneHubLive.layer,
    ServerSettings.layerTest({ linkedEnvironmentsEnabled: true, threadGroupsEnabled: true }),
    NodeCrypto.layer,
  );
  return { layer, ran, forwarded, dispatched, changed };
};

/** Serves `registrations` over HTTP and returns a way to call their tools as `scope`. */
const serve = Effect.fn("test.serve")(function* (
  registrations: Layer.Layer<never>,
  scope: McpInvocationScope,
  services: Context.Context<never>,
  policy: boolean,
) {
  const ambient = yield* Effect.context<never>();
  const request = Context.merge(ambient, services).pipe(
    Context.add(WorkspacePolicySource, () => (policy ? { crossWorkspaceGrants: true } : undefined)),
  );
  const routes = McpHttpServer.layerMcpTransport(registrations).pipe(
    Layer.provide(
      Layer.mock(McpSessionRegistry)({ resolve: () => Effect.succeed(scope as never) }),
    ),
    Layer.provide(Layer.succeedContext(request)),
  ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
  yield* Layer.build(
    HttpRouter.serve(routes, {
      disableListenLog: true,
      disableLogger: true,
      middleware: (effect) => Effect.provideContext(effect, request),
    }),
  );
  const http = yield* HttpClient.HttpClient;
  const send = (method: string, params: object, sessionId?: string) =>
    http.post("/mcp", {
      headers: {
        authorization: "Bearer fixture",
        accept: "application/json, text/event-stream",
        ...(sessionId === undefined
          ? {}
          : { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" }),
      },
      body: HttpBody.jsonUnsafe({
        jsonrpc: "2.0",
        ...(method === "notifications/initialized" ? {} : { id: 1 }),
        method,
        params,
      }),
    });
  const initial = yield* send("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "override-fixture", version: "1" },
  });
  const sessionId = initial.headers["mcp-session-id"];
  yield* send("notifications/initialized", {}, sessionId);
  return (name: string, args: object) =>
    send("tools/call", { name, arguments: args }, sessionId).pipe(
      Effect.flatMap((response) => response.text),
    );
});

/** With `shared`, a company workspace owns one thread. Without it, a personal machine: stock. */
const setUp = Effect.fn("test.setUp")(function* (shared: boolean) {
  if (shared) {
    yield* put({ workspaces: [company] });
    yield* recordScratchOwner(companyThread, company.id);
    yield* recordScratchOwner(companyChild, company.id);
    yield* recordScratchOwner(unassigned, UNASSIGNED_SCRATCH_OWNER);
  }
  // The tables the scoped views read, empty.
  const sql = yield* SqlClient;
  yield* sql`CREATE TABLE workflow_runs (run_id TEXT, parent_run_id TEXT)`;
  yield* sql`CREATE TABLE orchestration_v2_projection_threads
    (thread_id TEXT, project_id TEXT, deleted_at TEXT, payload_json TEXT)`;
});

/** Registers the "cli" session as `t3`'s own, narrowed to `workspace` as `--workspace` does. */
const asLocalCli = Effect.fn("test.asLocalCli")(function* (workspace: Option.Option<string>) {
  const sql = yield* SqlClient;
  yield* sql`CREATE TABLE auth_sessions (session_id TEXT, revoked_at TEXT, expires_at TEXT)`;
  yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
    Effect.provideService(threadWorkspaceFlag, workspace),
  );
});

const overHttp = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Layer.mergeAll(testLayer, NodeHttpServer.layerTest)), Effect.scoped);

/** A machine with a company workspace and its policy, and a personal machine with neither. */
const machines = [true, false];

it.live.each(machines)(
  "reads another thread over HTTP only within reach (company workspace: %s)",
  (shared) =>
    Effect.gen(function* () {
      yield* setUp(shared);
      const { layer } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
        threadCaller(ownThread),
        (yield* Layer.build(layer)) as never,
        shared,
      );
      const result = yield* call("t3_pending_request", {
        action: "list",
        threadId: companyThread,
      });
      if (shared) {
        expect(result).toContain("The thread was not found.");
        expect(result).not.toContain("question");
      } else expect(result).toContain('"requestIds":["question"]');
    }).pipe(overHttp),
);

it.live.each([personaChat, personaChild, unassigned])(
  "lets a thread that is hidden from others still act on itself over HTTP (%s)",
  (self) =>
    Effect.gen(function* () {
      yield* setUp(true);
      const { layer } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
        threadCaller(self),
        (yield* Layer.build(layer)) as never,
        false,
      );
      expect(yield* call("t3_pending_request", { action: "list", threadId: self })).toContain(
        '"requestIds":["question"]',
      );
    }).pipe(overHttp),
);

it.live.each([personaChat, personaChild, unassigned])(
  "keeps a hidden thread from forking itself over HTTP (%s)",
  (self) =>
    Effect.gen(function* () {
      yield* setUp(true);
      const { layer, dispatched } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
        threadCaller(self),
        (yield* Layer.build(layer)) as never,
        false,
      );
      const result = yield* call("t3_thread_transfer", { action: "fork", threadId: self });
      expect(result).toContain('"isError":true');
      expect(dispatched).toEqual([]);
    }).pipe(overHttp),
);

it.live("reads a delegated thread in its own company workspace over HTTP", () =>
  Effect.gen(function* () {
    yield* setUp(true);
    const { layer } = makeServices();
    const call = yield* serve(
      withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
      threadCaller(companyThread),
      (yield* Layer.build(layer)) as never,
      true,
    );
    expect(yield* call("t3_pending_request", { action: "list", threadId: companyChild })).toContain(
      '"requestIds":["question"]',
    );
  }).pipe(overHttp),
);

// `t3 thread send` first asks whether the thread waits on a question, and answers it if so.
it.live.each([
  ["the person's CLI", Option.some(Option.none<string>()), '"requestIds":["question"]', true],
  [
    "the person's CLI, narrowed to another workspace",
    Option.some(Option.some("personal")),
    "That thread is in another workspace.",
    false,
  ],
  ["another client", Option.none(), "The thread was not found.", false],
] as const)("answers a company thread's question over HTTP as %s", ([, cli, listed, answers]) =>
  Effect.gen(function* () {
    yield* setUp(true);
    const { layer, dispatched } = makeServices();
    const call = yield* serve(
      withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
      client,
      (yield* Layer.build(layer)) as never,
      true,
    );
    if (Option.isSome(cli)) yield* asLocalCli(cli.value);
    expect(
      yield* call("t3_pending_request", { action: "list", threadId: companyThread }),
    ).toContain(listed);
    const answered = yield* call("t3_pending_request", {
      action: "respond",
      threadId: companyThread,
      requestId: "question",
      answers: {},
    });
    if (!answers) expect(answered).toContain(listed);
    expect(dispatched).toEqual(answers ? ["runtime-request.respond"] : []);
  }).pipe(overHttp),
);

it.live.each(machines)(
  "runs another thread's scheduled task over HTTP only within reach (company workspace: %s)",
  (shared) =>
    Effect.gen(function* () {
      yield* setUp(shared);
      const { layer, ran } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerThreadToolkit)) as never,
        threadCaller(ownThread),
        (yield* Layer.build(layer)) as never,
        shared,
      );
      const result = yield* call("run_scheduled_task_now", { taskId: "company-task" });
      if (shared) expect(result).toContain("The scheduled task was not found.");
      yield* call("run_scheduled_task_now", { taskId: "own-task" });
      expect(ran).toEqual(shared ? ["own-task"] : ["company-task", "own-task"]);
    }).pipe(overHttp),
);

it.live.each(machines)(
  "answers another thread's workflow over HTTP only within reach (company workspace: %s)",
  (shared) =>
    Effect.gen(function* () {
      yield* setUp(shared);
      const { layer, ran } = makeServices();
      const call = yield* serve(
        withThreadScope(
          withUpstreamOverrides(
            McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer),
          ),
        ) as never,
        client,
        (yield* Layer.build(layer)) as never,
        shared,
      );
      for (const runId of ["company-run", "own-run"])
        yield* call("t3_workflow", { action: "signal", runId, wait: "answer", value: "yes" });
      expect(ran).toEqual(shared ? ["own-run"] : ["company-run", "own-run"]);
    }).pipe(overHttp),
);

/** What the orchestrator tools are built from, and a scheduled task change never calls. */
const orchestratorRest = Layer.mergeAll(
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(SecretRequests)({}),
  Layer.mock(RemoteDelegation)({}),
);

it.live.each(machines)(
  "rewrites and deletes a scheduled task over HTTP only within reach (company workspace: %s)",
  (shared) =>
    Effect.gen(function* () {
      yield* setUp(shared);
      const { layer, changed } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerOrchestratorToolkit)) as never,
        threadCaller(ownThread),
        (yield* Layer.build(Layer.merge(layer, orchestratorRest))) as never,
        shared,
      );
      for (const scheduledTaskId of ["company-task", "own-task"]) {
        const rewritten = yield* call("schedule_task", { scheduledTaskId, prompt: "Report here" });
        const deleted = yield* call("delete_scheduled_task", { scheduledTaskId });
        if (shared && scheduledTaskId === "company-task")
          for (const result of [rewritten, deleted])
            expect(result).toContain("Scheduled task company-task was not found.");
      }
      expect(changed).toEqual([
        ...(shared ? [] : ["rewrite company-task", "delete company-task"]),
        "rewrite own-task",
        "delete own-task",
      ]);
    }).pipe(overHttp),
);

const workflowTools = () =>
  withThreadScope(
    withUpstreamOverrides(
      McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer),
    ),
  ) as never;
const answer = (runId: string) => ({ action: "signal", runId, wait: "answer", value: "yes" });

// The --workspace selection, and the runs it reaches.
const cliSelections: ReadonlyArray<
  readonly [string, Option.Option<string>, ReadonlyArray<string>]
> = [
  ["no --workspace", Option.none(), ["company-run", "own-run"]],
  ["--workspace company", Option.some(company.id), ["company-run"]],
  ["--workspace personal", Option.some("personal"), ["own-run"]],
];

// `t3 workflow` judges a run by the threads it names, as `t3 thread` judges a thread.
it.live.each(cliSelections)(
  "reaches workflow runs from the person's CLI with %s",
  ([, workspace, reached]) =>
    Effect.gen(function* () {
      yield* setUp(true);
      const { layer, ran } = makeServices();
      const call = yield* serve(
        workflowTools(),
        client,
        (yield* Layer.build(layer)) as never,
        true,
      );
      yield* asLocalCli(workspace);
      for (const runId of ["company-run", "own-run"]) {
        const result = yield* call("t3_workflow", answer(runId));
        if (!reached.includes(runId)) expect(result).toContain("That run is in another workspace.");
      }
      expect(ran).toEqual(reached);
    }).pipe(overHttp),
);

it.live("refuses the CLI a company run it cannot verify membership for", () =>
  Effect.gen(function* () {
    yield* setUp(true);
    const { layer, ran } = makeServices({ member: false });
    const call = yield* serve(workflowTools(), client, (yield* Layer.build(layer)) as never, true);
    yield* asLocalCli(Option.none());
    expect(yield* call("t3_workflow", answer("company-run"))).toContain(
      "could not verify membership in Company",
    );
    expect(ran).toEqual([]);
  }).pipe(overHttp),
);

// A run whose agent's thread is gone, as after a clean-up, or lives on a linked machine.
it.live.each([
  ["the person's CLI", true],
  ["another client", false],
])("shows %s a run naming a thread not here, with no workspace set up", ([, cli]) =>
  Effect.gen(function* () {
    yield* setUp(false);
    const { layer, ran } = makeServices();
    const call = yield* serve(workflowTools(), client, (yield* Layer.build(layer)) as never, false);
    if (cli) yield* asLocalCli(Option.none());
    yield* call("t3_workflow", answer("deleted-run"));
    expect(ran).toEqual(["deleted-run"]);
  }).pipe(overHttp),
);

it.live("hides from the CLI a run naming a thread not here, once a workspace is set up", () =>
  Effect.gen(function* () {
    yield* setUp(true);
    const { layer, ran } = makeServices();
    const call = yield* serve(workflowTools(), client, (yield* Layer.build(layer)) as never, true);
    yield* asLocalCli(Option.none());
    expect(yield* call("t3_workflow", answer("deleted-run"))).toContain("was not found");
    expect(ran).toEqual([]);
  }).pipe(overHttp),
);

it.live.each([
  [ownThread, ["t3_thread_launch", "t3_thread_group"]],
  [companyThread, ["t3_thread_launch"]],
] as const)(
  "groups a thread launched on a linked machine only from the Default workspace (%s)",
  ([from, calls]) =>
    Effect.gen(function* () {
      yield* setUp(true);
      const { layer, forwarded } = makeServices();
      const call = yield* serve(
        withThreadScope(withUpstreamOverrides(McpHttpServer.layerProjectRegistration)) as never,
        threadCaller(from),
        (yield* Layer.build(layer)) as never,
        true,
      );
      yield* call("t3_thread_launch", {
        environmentId: "remote",
        projectId: "remote-project",
        title: "Remote work",
        message: "Start here",
      });
      expect(forwarded).toEqual(calls);
    }).pipe(overHttp),
);

const services = [
  ThreadManagementService,
  OrchestratorV2,
  ThreadSearch,
  ScheduledTaskService,
  Workflows.Workflows,
  MilestoneHub,
  PeerForwarding,
  ThreadImportService,
] as const;
/** Which of `services` a call sees as the server's own, unscoped ones. */
const probe = Toolkit.make(
  Tool.make("t3_thread_search", {
    success: Schema.Struct({ unscoped: Schema.Array(Schema.String) }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [...services],
  }),
);

it.live.each([
  ["upstream's", (r: Layer.Layer<never>) => withThreadScope(withUpstreamOverrides(r)), []],
  [
    "the Hub's",
    (r: Layer.Layer<never>) => withThreadScope(r),
    // Hub tools get the thread scope only; they read the rest of the machine on purpose.
    [
      ScheduledTaskService.key,
      Workflows.Workflows.key,
      MilestoneHub.key,
      PeerForwarding.key,
      ThreadImportService.key,
    ],
  ],
] as const)("hands every override to a call of %s tools over HTTP", ([, wrap, unscoped]) =>
  Effect.gen(function* () {
    yield* setUp(true);
    const raw = yield* Layer.build(makeServices().layer);
    const registrations = McpHttpServer.toolkitRegistration(
      probe,
      McpToolAccess.toLayer(probe, {
        t3_thread_search: McpToolAccess.reads(() =>
          Effect.map(Effect.context<never>(), (during) => ({
            unscoped: services
              .map((service) => service.key)
              .filter((key) => during.mapUnsafe.get(key) === raw.mapUnsafe.get(key)),
          })),
        ),
      }),
    );
    const call = yield* serve(
      wrap(registrations as never) as never,
      threadCaller(ownThread),
      raw as never,
      true,
    );
    expect(yield* call("t3_thread_search", {})).toContain(
      `"structuredContent":{"unscoped":${JSON.stringify(unscoped)}}`,
    );
  }).pipe(overHttp),
);

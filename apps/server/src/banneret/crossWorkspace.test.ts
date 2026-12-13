import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  type BanneretEnrolmentView,
  CLIENT_GUARDED_RPC_SCOPES,
  CROSS_WORKSPACE_WS_METHODS,
  CommandId,
  CAPABILITIES_PATH,
  EnvironmentId,
  type OrchestrationProjectShell,
  type MilestoneEvent,
  MilestoneId,
  MessageId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  type RepositoryIdentity,
  RunId,
  type ScheduledTask,
  ThreadId,
  type WorkflowQuestion,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Runtime from "effect/Runtime";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import { Command } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import { expect } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { OrchestratorMcpService } from "../mcp/OrchestratorMcpService.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendResult,
} from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { ProcessRunner } from "../processRunner.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { readActiveAgentThreads } from "./activeAgentThreads.ts";
import { withThreadScope } from "./agents/transport.ts";
import {
  makeAgentWorkspaceThreads,
  scopedThreads,
  ThreadDiscovery,
} from "./agentWorkspaceThreads.ts";
import { seededGrant, testAuthority, testProof } from "./grantAuthority.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { crossWorkspaceCommand } from "./crossWorkspaceCli.ts";
import { personRequests } from "./personRequests.ts";
import { PeerSenderKeys } from "./peerSenderIdentity.ts";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { bindLocalThreadCli, LocalThreadCliCall, threadWorkspaceFlag } from "./localThreadCli.ts";
import { prepareMcpThreadLaunch } from "./mcpProjectLaunch.ts";
import { scopedMilestoneHub } from "./scopedMilestones.ts";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";
import { scopeRelatedThreads } from "./scopedRelatedThreads.ts";
import { scopedScheduledTasks, scopedWorkflows } from "./scopedTasksAndWorkflows.ts";
import { recordScratchOwner } from "./ScratchOwnership.ts";
import { put } from "./Workspaces.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { PeerThreadCall } from "./peerThreadCall.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  crossWorkspaceGrants: true,
  deviceConfirmation: true,
}));

const company = {
  id: "company",
  name: "Company",
  kind: "solo" as const,
  projectKeys: [],
  updatedAt: "2026-01-01T00:00:00Z",
};
const scratch = ProjectId.make("scratch");
const environmentId = EnvironmentId.make("local");
const personalThread = ThreadId.make("personal");
const companyThread = ThreadId.make("company");
const orchestrator = ThreadId.make("orchestrator");
const peerThread = ThreadId.make("peer-work");

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "cross-workspace-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(testAuthority),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(id === scratch),
    }),
  ),
);

const caller = (over: Partial<McpInvocationScope>): McpInvocationScope => ({
  environmentId,
  capabilities: new Set(["orchestration"] as const),
  issuedAt: 0,
  requestNamespace: "test",
  thread: undefined,
  client: undefined,
  ...over,
});
/** A signed-in CLI: a client with no thread and no person authority. */
const cli = caller({
  client: { sessionId: "cli", label: "t3 thread cli", access: "full-access" },
});
const outsideAgent = caller({
  client: { sessionId: "oauth", label: "t3 thread cli", access: "full-access" },
});
const grantedThread = ThreadId.make("granted-orchestrator");
/** A thread a person granted: the one way to reach every workspace here. */
const granted = caller({
  thread: {
    threadId: grantedThread,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
});
const orchestratorCaller = caller({
  thread: {
    threadId: orchestrator,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
});

const shells = [personalThread, companyThread, orchestrator, peerThread].map((id) => ({
  ...liveThreadShell(id),
  projectId: scratch,
  ...(id === peerThread ? { linkOrigin: { sessionId: "peer", label: "Peer" } } : {}),
}));
const peer = (access: "full-access" | "approval-required" | "read-only") =>
  caller({ client: { sessionId: "peer", label: "Peer", linked: true, access } });
const shellSnapshot = (threadIds?: ReadonlyArray<ThreadId>, entries = shells) => ({
  schemaVersion: 1,
  snapshotSequence: 0,
  threads: entries.filter((shell) => threadIds === undefined || threadIds.includes(shell.id)),
  archivedThreads: [],
});
const makeThreadMocks = (entries = shells) =>
  Layer.mergeAll(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(entries.find((shell) => shell.id === id) ?? null),
      getShellSnapshot: (options) => Effect.succeed(shellSnapshot(options?.threadIds, entries)),
      listProjectThreads: () => Effect.succeed(entries),
      sendToThread: () => Effect.succeed({ delivery: "queued" } as ThreadManagementSendResult),
      waitForThread: ({ threadId }) => Effect.succeed({ threadId, run: null, timedOut: false }),
      interruptThread: () => Effect.succeed({ type: "no_active_run" as const }),
      dispatch: () => Effect.succeed({ sequence: 0 } as never),
    }),
    Layer.mock(OrchestratorV2)({ dispatch: () => Effect.succeed({ sequence: 0 } as never) }),
  );
const threadMocks = makeThreadMocks();
const ownWorkspaces = Effect.gen(function* () {
  yield* put({ workspaces: [company] });
  yield* recordScratchOwner(companyThread, company.id);
});

it.effect("hides another workspace's active thread from a restricted peer that started it", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const entries = shells
      .filter(({ id }) => id === personalThread || id === companyThread)
      .map((shell) => ({ ...shell, linkOrigin: { sessionId: "peer", label: "Peer" } }));
    const activity = yield* readActiveAgentThreads({
      sessionId: "peer",
      environmentId,
      access: "approval-required",
      owner: false,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) }),
          Layer.mock(ThreadManagementService)({
            listActiveShellIndex: () =>
              Effect.succeed(
                entries.map(({ id, projectId, lineage }) => ({
                  id,
                  projectId,
                  lineage,
                  settledOverride: null,
                  settledAt: null,
                  pinnedAt: null,
                  pinOrderKey: null,
                  snoozedUntil: null,
                  mayBeLive: true,
                  mayBeStuck: false,
                  hasRemoteTasks: false,
                })),
              ),
            getShellSnapshot: (options) =>
              Effect.succeed(shellSnapshot(options?.threadIds, entries)),
          }),
        ),
      ),
    );
    expect(activity?.map(({ threadId, title }) => [threadId, title])).toEqual([
      [personalThread, personalThread],
    ]);
  }).pipe(Effect.provide(testLayer)),
);

const grantTo = (threadId: ThreadId) =>
  Effect.flatMap(crossWorkspaceGrants, (grants) =>
    Effect.andThen(
      grants.ready,
      grants.grant(threadId, undefined, seededGrant(threadId, undefined)),
    ),
  );

/** What a caller reaches of the company thread: listing, reading, sending and waiting. */
const setup = Effect.fn("test.crossWorkspaceReach")(function* (
  guestShared: boolean | Ref.Ref<boolean> = false,
  finishWait: Effect.Effect<void> = Effect.void,
  project?: OrchestrationProjectShell,
  linkOrigin?: (typeof shells)[number]["linkOrigin"],
) {
  yield* ownWorkspaces;
  const mocks = yield* Layer.build(
    project === undefined && linkOrigin === undefined
      ? threadMocks
      : makeThreadMocks(
          shells.map((shell) =>
            shell.id === companyThread
              ? {
                  ...shell,
                  projectId: project?.id ?? shell.projectId,
                  ...(linkOrigin && { linkOrigin }),
                }
              : shell,
          ),
        ),
  );
  const engine = Context.get(mocks, OrchestratorV2);
  const service = Context.get(mocks, ThreadManagementService);
  const [threads] = yield* makeAgentWorkspaceThreads(
    {
      ...service,
      waitForThread: (input) => Effect.andThen(finishWait, service.waitForThread(input)),
    },
    {
      ...engine,
      getThreadRecords: (id) =>
        Effect.map(
          typeof guestShared === "boolean" ? Effect.succeed(guestShared) : Ref.get(guestShared),
          (shared) =>
            ({
              thread: { guestShare: shared && id === companyThread ? { messages: [] } : null },
            }) as never,
        ),
    },
    { listShells: () => Effect.succeed(project === undefined ? [] : [project]) },
  );
  const target = { threadId: companyThread, projectId: project?.id ?? scratch };
  return (scope: McpInvocationScope, threadId = companyThread) =>
    Effect.gen(function* () {
      const listed = (yield* threads.listProjectThreads({ includeSubagents: false })).map(
        (thread) => thread.id,
      );
      const read = (yield* threads.getThreadShell(threadId)) !== null;
      const send = yield* threads
        .sendToThread({
          ...target,
          threadId,
          commandId: CommandId.make("send"),
          messageId: MessageId.make("hello"),
          text: "Hello",
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.isSuccess);
      const wait = yield* threads
        .waitForThread({ ...target, threadId, timeoutMs: 1 })
        .pipe(Effect.isSuccess);
      return { company: listed.includes(threadId), read, send, wait };
    }).pipe(Effect.provideService(McpInvocationContext, scope));
});

const none = { company: false, read: false, send: false, wait: false };
const all = { company: true, read: true, send: true, wait: true };

it.effect("only reaches its own workspace when a client has no local CLI thread scope", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    // The old marker path grants nothing, whoever creates it.
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const markers = path.join(stateDir, "banneret", "local-cli-sessions");
    yield* fs.makeDirectory(path.join(markers, "oauth"), { recursive: true });
    expect(yield* reach(outsideAgent)).toEqual(none);
    // A client with no thread, at Full access: it reaches nothing outside its own workspace.
    expect(yield* reach(cli)).toEqual(none);
    expect(yield* reach({ ...cli, client: { ...cli.client!, linked: true } })).toEqual(none);
    expect(
      yield* reach({ ...cli, client: { ...cli.client!, access: "approval-required" } }),
    ).toEqual(none);
    // A granted thread does, and only while it is granted.
    expect(yield* reach(granted)).toEqual(none);
    yield* grantTo(grantedThread);
    expect(yield* reach(granted)).toEqual(all);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("only the local CLI thread tools use their session's workspace selection", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    yield* seedLink("cli", "Thread CLI");
    const id = AuthSessionId.make("cli");
    const outsideWorkspace = yield* Ref.make(false);
    const call = {
      target: companyThread,
      outsideWorkspace,
      lookupFailed: yield* Ref.make(false),
    };
    const companyReach = reach(cli).pipe(Effect.provideService(LocalThreadCliCall, call));
    const bind = (selected: Option.Option<string>) =>
      bindLocalThreadCli(id).pipe(Effect.provideService(threadWorkspaceFlag, selected));

    yield* Effect.gen(function* () {
      yield* bind(Option.none());
      expect(yield* companyReach).toEqual(all);
      expect(yield* reach(cli)).toEqual(none);
      expect(
        yield* reach(outsideAgent).pipe(Effect.provideService(LocalThreadCliCall, call)),
      ).toEqual(none);
    }).pipe(Effect.scoped);
    expect(yield* companyReach).toEqual(none);

    yield* Effect.gen(function* () {
      yield* bind(Option.some(company.id));
      expect(yield* companyReach).toEqual(all);
    }).pipe(Effect.scoped);
    yield* bind(Option.some("personal"));
    expect(yield* companyReach).toEqual(none);
    expect(yield* Ref.get(outsideWorkspace)).toBe(true);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("lets a local wake reach work started through an old Full access link", () =>
  Effect.gen(function* () {
    const origin = { sessionId: "old-link", label: "Old link" };
    const workspaceRoot = "/company-folder";
    const project: OrchestrationProjectShell = {
      id: ProjectId.make("company-project"),
      title: "Test company project",
      workspaceRoot,
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: company.updatedAt,
      updatedAt: company.updatedAt,
    };
    const full = yield* setup(false, Effect.void, project, { ...origin, access: "full-access" });
    const fenced = yield* setup(false, Effect.void, project, origin);
    yield* put({
      workspaces: [
        {
          ...company,
          updatedAt: "2026-02-01T00:00:00Z",
          projectKeys: [`path:${environmentId}:${workspaceRoot}`, "repo:github.com/example/other"],
        },
      ],
    });
    yield* seedLink("cli", "Thread CLI");
    yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
      Effect.provideService(threadWorkspaceFlag, Option.none()),
    );
    const call = {
      target: companyThread,
      outsideWorkspace: yield* Ref.make(false),
      lookupFailed: yield* Ref.make(false),
      listWorkspaceNames: new Map<ThreadId, string>(),
    };
    expect(yield* full(cli).pipe(Effect.provideService(LocalThreadCliCall, call))).toEqual(all);
    expect(call.listWorkspaceNames.get(companyThread)).toBe(company.name);
    expect(yield* fenced(cli).pipe(Effect.provideService(LocalThreadCliCall, call))).toEqual(none);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        testLayer,
        Layer.mock(ProjectEnrichmentService)({
          readRepositoryIdentity: () => Effect.succeed(null),
        }),
        Layer.mock(ProcessRunner)({
          run: () =>
            Effect.succeed({
              stdout: "",
              stderr: "fatal: not a git repository (or any of the parent directories): .git",
              code: ChildProcessSpawner.ExitCode(128),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        }),
      ),
    ),
    Effect.scoped,
    withCompanyPolicy,
  ),
);

it.effect(
  "only reaches Enterprise chats with current membership and a valid machine enrolment",
  () =>
    Effect.gen(function* () {
      const reach = yield* setup();
      const origin = "https://company.example";
      yield* put({
        workspaces: [
          {
            ...company,
            kind: "enterprise",
            updatedAt: "2026-02-01T00:00:00Z",
            relay: { origin, displayName: company.name },
          },
        ],
      });
      yield* seedLink("cli", "Thread CLI");
      yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
        Effect.provideService(threadWorkspaceFlag, Option.none()),
      );
      const me = {
        id: "owner",
        login: "owner",
        role: { id: "founder", name: "Founder" },
        admission: "member",
        permissions: [],
      } as const;
      const status: BanneretEnrolmentView = {
        state: "configured",
        health: "healthy",
        workspaceId: company.id,
        relayOrigin: origin,
        machineId: "machine",
        me,
      };
      const enrolment = yield* BanneretEnrolment;
      const targetRefusal = yield* Ref.make<string | undefined>(undefined);
      const run = Effect.fn("test.cliEnrolment")(function* (
        view: BanneretEnrolmentView,
        signedGet: RelayEnrolment["signedGet"],
      ) {
        const outsideWorkspace = yield* Ref.make(false);
        return yield* reach(cli).pipe(
          Effect.provideService(LocalThreadCliCall, {
            target: companyThread,
            outsideWorkspace,
            lookupFailed: yield* Ref.make(false),
            targetRefusal,
          }),
          Effect.provideService(BanneretEnrolment, {
            ...enrolment,
            relay: (url) =>
              Effect.succeed(
                url === origin
                  ? ({ status: Effect.succeed(view), signedGet } as RelayEnrolment)
                  : undefined,
              ),
          }),
        );
      });
      const answer =
        (admission: "member" | "outside"): RelayEnrolment["signedGet"] =>
        (target) => {
          expect(target).toBe(CAPABILITIES_PATH);
          return Effect.succeed({
            status: 200,
            etag: undefined,
            bytes: new Uint8Array(),
            body: {
              me: { ...me, admission },
            },
          });
        };
      expect(yield* run(status, answer("member"))).toEqual(all);
      let accepted = false;
      const afterListing: RelayEnrolment["signedGet"] = (target) =>
        Effect.suspend(() => {
          const admission = accepted ? "outside" : "member";
          accepted = true;
          return answer(admission)(target);
        });
      expect(yield* run(status, afterListing)).toEqual({ ...none, company: true });
      // The enrolment still shows the last accepted member state when the new reply says outside.
      expect(yield* run(status, answer("outside"))).toEqual(none);
      expect(yield* Ref.get(targetRefusal)).toContain("could not verify membership in Company");
      expect(yield* run({ ...status, state: "revoked" }, answer("member"))).toEqual(none);
      // A revocation the Hub just learned about, including a pinned relay that holds its saved state.
      expect(
        yield* run(status, () =>
          Effect.fail(
            new RelayCallError({
              code: "token_revoked",
              status: 401,
              message: "Revoked",
              retryable: false,
            }),
          ),
        ),
      ).toEqual(none);
    }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("hides guest-shared threads from local CLI listing, reads and sends", () =>
  Effect.gen(function* () {
    const reach = yield* setup(true);
    yield* seedLink("cli", "Thread CLI");
    yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
      Effect.provideService(threadWorkspaceFlag, Option.none()),
    );
    const outsideWorkspace = yield* Ref.make(false);
    expect(
      yield* reach(cli).pipe(
        Effect.provideService(LocalThreadCliCall, {
          target: companyThread,
          outsideWorkspace,
          lookupFailed: yield* Ref.make(false),
        }),
      ),
    ).toEqual(none);
    expect(yield* Ref.get(outsideWorkspace)).toBe(false);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("discards a CLI wait result when the thread gains a guest share during the wait", () =>
  Effect.gen(function* () {
    const shared = yield* Ref.make(false);
    const waiting = yield* Deferred.make<void>();
    const reply = yield* Deferred.make<void>();
    const reach = yield* setup(
      shared,
      Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Deferred.await(reply))),
    );
    yield* seedLink("cli", "Thread CLI");
    yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
      Effect.provideService(threadWorkspaceFlag, Option.none()),
    );
    const result = yield* reach(cli).pipe(
      Effect.provideService(LocalThreadCliCall, {
        target: companyThread,
        outsideWorkspace: yield* Ref.make(false),
        lookupFailed: yield* Ref.make(false),
      }),
      Effect.forkScoped,
    );
    yield* Deferred.await(waiting);
    yield* Ref.set(shared, true);
    yield* Deferred.succeed(reply, undefined);
    expect(yield* Fiber.join(result)).toEqual({ ...all, wait: false });
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("denies Personal thread access when the CLI workspace lookup fails", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    expect(yield* reach(cli, personalThread)).toEqual(all);
    yield* seedLink("cli", "Thread CLI");
    yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
      Effect.provideService(threadWorkspaceFlag, Option.none()),
    );
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TABLE banneret_local_thread_cli`;
    const lookupFailed = yield* Ref.make(false);
    expect(
      yield* reach(cli, personalThread).pipe(
        Effect.provideService(LocalThreadCliCall, {
          target: personalThread,
          outsideWorkspace: yield* Ref.make(false),
          lookupFailed,
        }),
      ),
    ).toEqual(none);
    expect(yield* Ref.get(lookupFailed)).toBe(true);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("refuses a launch into an Enterprise project whose enrolment was revoked", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("company-project");
    const workspaceRoot = "/company-project";
    const origin = "https://company.example";
    yield* put({
      workspaces: [
        {
          ...company,
          kind: "enterprise",
          projectKeys: [`path:${environmentId}:${workspaceRoot}`],
          relay: { origin, displayName: company.name },
        },
      ],
    });
    const enrolment = yield* BanneretEnrolment;
    const failure = yield* prepareMcpThreadLaunch(undefined, cli, projectId).pipe(
      Effect.provide(
        Layer.mock(ProjectService)({
          getShell: () =>
            Effect.succeedSome({
              id: projectId,
              workspaceRoot,
              legacyScratch: false,
              repositoryIdentity: null,
            } as never),
        }),
      ),
      Effect.provideService(BanneretEnrolment, {
        ...enrolment,
        relay: () =>
          Effect.succeed({
            status: Effect.succeed({
              state: "revoked",
              relayOrigin: origin,
              workspaceId: company.id,
            }),
          } as RelayEnrolment),
      }),
      Effect.flip,
    );
    expect(failure.message).toContain("Could not confirm with Company's relay");
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.live("refuses every CLI thread operation when the repo ownership lookup times out", () =>
  Effect.gen(function* () {
    const workspaceRoot = "/company-repo";
    const identity: RepositoryIdentity = {
      canonicalKey: "github.com/example/company",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/example/company.git",
      },
    };
    const project: OrchestrationProjectShell = {
      id: ProjectId.make("company-project"),
      title: "Test company project",
      workspaceRoot,
      // The project shell can still carry the last successful lookup.
      repositoryIdentity: identity,
      defaultModelSelection: null,
      scripts: [],
      createdAt: company.updatedAt,
      updatedAt: company.updatedAt,
    };
    const relayOrigin = "https://company.example";
    const fixtures = Layer.mergeAll(
      Layer.mock(ProjectService)({ getShell: () => Effect.succeedSome(project) }),
      Layer.mock(ProjectEnrichmentService)({
        readRepositoryIdentity: () =>
          Effect.never.pipe(
            Effect.timeoutOrElse({
              duration: "1 millis",
              orElse: () => Effect.succeed(null),
            }),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      const reach = yield* setup(false, Effect.void, project);
      yield* put({
        workspaces: [
          {
            ...company,
            kind: "enterprise",
            updatedAt: "2026-02-01T00:00:00Z",
            projectKeys: [`repo:${identity.canonicalKey}`],
            relay: { origin: relayOrigin, displayName: company.name },
          },
        ],
      });
      yield* seedLink("cli", "Thread CLI");
      yield* bindLocalThreadCli(AuthSessionId.make("cli")).pipe(
        Effect.provideService(threadWorkspaceFlag, Option.none()),
      );
      const enrolment = yield* BanneretEnrolment;
      yield* Effect.gen(function* () {
        expect(yield* reach(cli)).toEqual(none);
        expect(yield* reach(cli, personalThread)).toEqual(all);
        const failure = yield* Effect.flip(prepareMcpThreadLaunch(undefined, cli, project.id));
        expect(failure.message).toContain("Could not read the Git remote");
      }).pipe(
        Effect.provideService(LocalThreadCliCall, {
          target: companyThread,
          outsideWorkspace: yield* Ref.make(false),
          lookupFailed: yield* Ref.make(false),
        }),
        Effect.provideService(BanneretEnrolment, {
          ...enrolment,
          relay: () =>
            Effect.succeed({
              status: Effect.succeed({
                state: "revoked",
                relayOrigin,
                workspaceId: company.id,
              }),
            } as RelayEnrolment),
        }),
      );
    }).pipe(Effect.provide(fixtures));
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("reaches other workspaces from an orchestrator thread only while it is granted", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    const grants = yield* crossWorkspaceGrants;
    expect(yield* reach(orchestratorCaller)).toEqual(none);
    yield* grants.grant(orchestrator, undefined, seededGrant(orchestrator, undefined));
    expect(yield* reach(orchestratorCaller)).toEqual(all);
    // The grant belongs to the thread, not to agents it starts or other callers.
    const child = { ...orchestratorCaller.thread!, threadId: personalThread };
    expect(yield* reach({ ...orchestratorCaller, thread: child })).toEqual(none);
    expect(yield* reach(outsideAgent)).toEqual(none);
    yield* grants.revoke({ id: "local-revoke", threadId: orchestrator, linkId: null });
    expect(yield* reach(orchestratorCaller)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("grants nothing when the grants cannot be read", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TABLE banneret_cross_workspace_grants`;
    yield* sql`CREATE TABLE banneret_cross_workspace_grants (other TEXT)`;
    expect(yield* reach(orchestratorCaller)).toEqual(none);
    // The caller keeps its own workspace.
    const own = yield* reach({
      ...orchestratorCaller,
      thread: { ...orchestratorCaller.thread!, threadId: companyThread },
    });
    expect(own).toEqual(all);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("keeps linked clients below Full access to their own link's work", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    yield* (yield* crossWorkspaceGrants).grant(
      orchestrator,
      undefined,
      seededGrant(orchestrator, undefined),
    );
    const linked = caller({
      client: { sessionId: "peer", label: "Peer", linked: true, access: "approval-required" },
    });
    expect(yield* reach(linked)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("searches only threads the caller can reach", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const hit = (threadId: ThreadId, source: "title" | "user") => ({
      threadId,
      projectId: scratch,
      title: threadId,
      source,
    });
    const context = yield* Layer.build(
      scopedThreads.pipe(
        Layer.provide(threadMocks),
        Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
        Layer.provide(
          Layer.mock(ThreadSearch)({
            searchThreads: () =>
              Effect.succeed({
                matches: [
                  hit(companyThread, "title"),
                  hit(personalThread, "title"),
                  hit(companyThread, "user"),
                ],
              }),
            search: () => Effect.succeed({ matches: [] }),
          }),
        ),
      ),
    );
    const search = Context.get(context, ThreadSearch);
    // Another project is named outright, so the caller's own project cannot hide a leak.
    const found = (scope: McpInvocationScope) =>
      search.searchThreads({ query: "company", projectId: scratch, limit: 10 }).pipe(
        Effect.map(({ matches }) => matches.map((match) => match.threadId)),
        Effect.provideService(McpInvocationContext, scope),
      );
    expect(yield* found(orchestratorCaller)).toEqual([personalThread]);
    yield* (yield* crossWorkspaceGrants).grant(
      orchestrator,
      undefined,
      seededGrant(orchestrator, undefined),
    );
    expect(yield* found(orchestratorCaller)).toEqual([
      companyThread,
      personalThread,
      companyThread,
    ]);
    expect(yield* found(outsideAgent)).not.toContain(companyThread);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

const searchHit = (threadId: ThreadId, source: "title" | "user") => ({
  threadId,
  projectId: scratch,
  title: threadId,
  source,
});
it.live.each([true, false])(
  "uses the workspace policy (%s) when HTTP supplies a search service",
  (grantsEnabled) =>
    Effect.gen(function* () {
      yield* ownWorkspaces;
      const search = ThreadSearch.of({
        searchThreads: () =>
          Effect.succeed({
            matches: [searchHit(companyThread, "title"), searchHit(personalThread, "title")],
          }),
        search: () => Effect.succeed({ matches: [] }),
        searchOlderSettled: () => Effect.succeed([]),
      });
      const toolkit = Toolkit.make(
        Tool.make("t3_thread_search", {
          parameters: Schema.Struct({ query: Schema.String }),
          success: Schema.Struct({ matches: Schema.Array(ThreadId) }),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
          dependencies: [ThreadSearch],
        }),
      );
      const searchTool = McpHttpServer.toolkitRegistration(
        toolkit,
        McpToolAccess.toLayer(toolkit, {
          t3_thread_search: McpToolAccess.reads(({ query }) =>
            Effect.gen(function* () {
              const { matches } = yield* (yield* ThreadSearch).searchThreads({ query }).pipe(
                Effect.mapError(
                  () =>
                    // oxlint-disable-next-line t3code/require-error-cause -- Report only the CLI input error without echoing the decoder context or stdin.
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "Search could not be completed.",
                    }),
                ),
              );
              return { matches: matches.map(({ threadId }) => threadId) };
            }),
          ),
        }),
      );
      const registrations = withThreadScope(searchTool);
      const routes = McpHttpServer.layerMcpTransport(registrations).pipe(
        Layer.provide(threadMocks),
        Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
        Layer.provide(Layer.succeed(ThreadSearch, search)),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mock(McpSessionRegistry)({
            resolve: () =>
              Effect.succeed({
                ...orchestratorCaller,
                thread: orchestratorCaller.thread!,
              }),
          }),
        ),
      );
      yield* Layer.build(
        HttpRouter.serve(routes, {
          disableListenLog: true,
          disableLogger: true,
          middleware: (effect) =>
            effect.pipe(
              Effect.provideService(ThreadSearch, search),
              Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
                grantsEnabled && threadId === orchestratorCaller.thread?.threadId
                  ? { crossWorkspaceGrants: true }
                  : undefined,
              ),
            ),
        }),
      );
      const client = yield* HttpClient.HttpClient;
      const send = (method: string, params: object, sessionId?: string) =>
        client.post("/mcp", {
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
        clientInfo: { name: "search-fixture", version: "1" },
      });
      const sessionId = initial.headers["mcp-session-id"];
      expect(initial.status).toBe(200);
      expect(yield* initial.json).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
      expect(sessionId).toBeDefined();
      yield* send("notifications/initialized", {}, sessionId);
      const result = yield* send(
        "tools/call",
        { name: "t3_thread_search", arguments: { query: "work" } },
        sessionId,
      );
      expect(result.status).toBe(200);
      expect(yield* result.json).toMatchObject({
        result: {
          structuredContent: {
            matches: grantsEnabled ? [personalThread] : [companyThread, personalThread],
          },
        },
      });
    }).pipe(Effect.provide(Layer.mergeAll(testLayer, NodeHttpServer.layerTest)), Effect.scoped),
);

const searchMatch = (threadId: ThreadId) => ({
  threadId,
  projectId: scratch,
  source: "user" as const,
  snippet: `about ${threadId}`,
  messageCreatedAt: null,
});
/** Search and milestones as an MCP caller sees them, over the same thread mocks. */
const scopedServices = Layer.build(
  scopedMilestoneHub.pipe(
    Layer.provideMerge(scopedThreads),
    Layer.provide(threadMocks),
    Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
    Layer.provide(
      Layer.mock(ThreadSearch)({
        searchThreads: () =>
          Effect.succeed({
            matches: [
              searchHit(companyThread, "title"),
              searchHit(personalThread, "title"),
              searchHit(peerThread, "title"),
              searchHit(companyThread, "user"),
            ],
          }),
        search: ({ limit }) =>
          Effect.succeed({
            // Out-of-reach hits first: they must not use up the caller's limit.
            matches: [companyThread, companyThread, peerThread, personalThread]
              .map(searchMatch)
              .slice(0, limit),
          }),
      }),
    ),
    Layer.provide(MilestoneHub.layer),
  ),
);

it.effect("finds visible message hits that hidden threads crowd out of the first search", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const batches: Array<ReadonlyArray<ThreadId>> = [];
    const pointReads: Array<ThreadId> = [];
    const recorded = Layer.mergeAll(
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.sync(() => {
            pointReads.push(id);
            return shells.find((shell) => shell.id === id) ?? null;
          }),
        getShellSnapshot: (options) =>
          Effect.sync(() => {
            const ids = options?.threadIds ?? [];
            batches.push(ids);
            return shellSnapshot(ids);
          }),
      }),
      Layer.mock(OrchestratorV2)({}),
    );
    const context = yield* Layer.build(
      scopedThreads.pipe(
        Layer.provide(recorded),
        Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
        Layer.provide(
          Layer.mock(ThreadSearch)({
            // Upstream keeps only its 50 best message hits, here all in a hidden thread.
            searchThreads: () =>
              Effect.succeed({
                matches: Array.from({ length: 50 }, () => searchHit(companyThread, "user")),
              }),
            search: () =>
              Effect.succeed({ matches: [companyThread, personalThread].map(searchMatch) }),
          }),
        ),
      ),
    );
    const search = Context.get(context, ThreadSearch);
    const { matches } = yield* search
      .searchThreads({ query: "work", projectId: scratch, limit: 10 })
      .pipe(Effect.provideService(McpInvocationContext, orchestratorCaller));
    expect(matches.map((match) => [match.threadId, match.source, match.title])).toEqual([
      [personalThread, "user", personalThread],
    ]);
    expect(batches).toEqual([[companyThread], [personalThread]]);
    expect(pointReads).not.toContain(personalThread);
    expect(pointReads).not.toContain(companyThread);
    // Upstream drops archived threads' hits after its cut, so it can return fewer than it kept.
    const fewer = Context.get(
      yield* Layer.build(
        scopedThreads.pipe(
          Layer.provide(threadMocks),
          Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
          Layer.provide(
            Layer.mock(ThreadSearch)({
              searchThreads: () => Effect.succeed({ matches: [searchHit(companyThread, "user")] }),
              search: () =>
                Effect.succeed({ matches: [companyThread, personalThread].map(searchMatch) }),
            }),
          ),
        ),
      ),
      ThreadSearch,
    );
    const few = yield* fewer
      .searchThreads({ query: "work", projectId: scratch, limit: 10 })
      .pipe(Effect.provideService(McpInvocationContext, orchestratorCaller));
    expect(few.matches.map((match) => match.threadId)).toEqual([personalThread]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("lets a peer link discover only its own link's threads, at any access", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    yield* grantTo(grantedThread);
    const context = yield* scopedServices;
    const threads = Context.get(context, ThreadManagementService);
    const search = Context.get(context, ThreadSearch);
    const discovered = (scope: McpInvocationScope) =>
      Effect.gen(function* () {
        const titled = yield* search.searchThreads({ query: "work", projectId: scratch });
        const messages = yield* search.search({ query: "work", limit: 1 });
        const listed = yield* threads.listProjectThreads({ includeSubagents: false });
        return {
          search: titled.matches.map((match) => match.threadId),
          messages: messages.matches.map((match) => match.threadId),
          listed: listed.map((thread) => thread.id),
        };
      }).pipe(Effect.provideService(McpInvocationContext, scope));
    const own = { search: [peerThread], messages: [peerThread], listed: [peerThread] };
    expect(yield* discovered(peer("full-access"))).toEqual(own);
    expect(yield* discovered(peer("approval-required"))).toEqual(own);
    // Without a grant, naming a thread outside its own link reaches nothing either.
    expect(yield* reach(peer("full-access"))).toEqual(none);
    expect(yield* reach(peer("approval-required"))).toEqual(none);
    // Local callers keep their workspace; a granted orchestrator and the CLI reach every one.
    expect((yield* discovered(orchestratorCaller)).search).toEqual([personalThread, peerThread]);
    expect((yield* discovered(granted)).search).toEqual([
      companyThread,
      personalThread,
      peerThread,
      companyThread,
    ]);
    yield* (yield* crossWorkspaceGrants).grant(
      orchestrator,
      undefined,
      seededGrant(orchestrator, undefined),
    );
    expect((yield* discovered(orchestratorCaller)).listed).toEqual([
      personalThread,
      companyThread,
      orchestrator,
      peerThread,
    ]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

const laptop = EnvironmentId.make("laptop");
const remoteOrchestrator = ThreadId.make("remote-orchestrator");
/** A call through link session `link` for the laptop's orchestrator thread. */
const peerFrom = (
  environment: EnvironmentId,
  access: "full-access" | "approval-required" | "read-only",
  link = "peer",
) =>
  caller({
    client: {
      ...peer(access).client!,
      sessionId: link,
      senderThread: { environmentId: environment, threadId: remoteOrchestrator, title: "Plan" },
    },
  });
/** The cross-workspace lines a caller's reach writes, as `message op targetThread workspace`. */
const audited = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lines: Array<string> = [];
    const result = yield* effect.pipe(
      Effect.provide(
        Logger.layer(
          [
            Logger.make(({ message }) => {
              const [text, fields] = message as [string, Record<string, unknown> | undefined];
              if (!text.includes("cross-workspace access")) return;
              expect(fields).toMatchObject({ callerThread: remoteOrchestrator });
              lines.push(
                `${text} ${fields?.op} ${fields?.targetThread} ${fields?.targetWorkspace}`,
              );
            }),
          ],
          { mergeWithExisting: false },
        ),
      ),
    );
    return { result, lines };
  });

/** A live link session here, as pairing leaves it: its session row and the environment it named. */
const seedLink = (linkId: string, label: string, environment?: EnvironmentId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS auth_sessions (
      session_id TEXT PRIMARY KEY, client_label TEXT, issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, revoked_at TEXT
    )`;
    yield* sql`INSERT INTO auth_sessions (session_id, client_label, issued_at, expires_at)
      VALUES (${linkId}, ${label}, '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
    if (environment !== undefined) {
      yield* bindPeerLinkEnvironment(linkId, {
        peerLink: true,
        redirectUri: `http://127.0.0.1/t3code-peer-link?environment=${environment}`,
      });
    }
  });

const peerCredential = Buffer.alloc(32, 4).toString("base64url");
const ordinaryCredential = Buffer.alloc(32, 5).toString("base64url");
const ordinaryPeerThread = ThreadId.make("ordinary-peer-thread");
const peerDigest = (secret: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
  );

/** Each ID-named operation on `threadId`: "ok", or the error it failed with. */
const peerOps = Effect.gen(function* () {
  const credential = yield* peerDigest(peerCredential);
  const ordinary = yield* peerDigest(ordinaryCredential);
  const senderKeys = {
    incoming: [
      { sessionId: "peer", threadId: remoteOrchestrator, digest: credential },
      { sessionId: "peer", threadId: ordinaryPeerThread, digest: ordinary },
    ],
    outgoing: [],
  };
  const mocks = yield* Layer.build(threadMocks);
  const [threads, engine] = yield* makeAgentWorkspaceThreads(
    Context.get(mocks, ThreadManagementService),
    Context.get(mocks, OrchestratorV2),
    { listShells: () => Effect.succeed([]) },
  );
  return (scope: McpInvocationScope, threadId: ThreadId, proof = peerCredential) => {
    const target = { threadId, projectId: scratch };
    const outcome = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.as("ok"),
        Effect.catch((error) => Effect.succeed(error._tag)),
      );
    return Effect.all({
      read: threads
        .getThreadShell(threadId)
        .pipe(Effect.map((shell) => (shell === null ? "missing" : "ok"))),
      send: outcome(
        threads.sendToThread({
          ...target,
          commandId: CommandId.make("send"),
          messageId: MessageId.make("hello"),
          text: "Hello",
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
        }),
      ),
      wait: outcome(threads.waitForThread({ ...target, timeoutMs: 1 })),
      interrupt: outcome(
        threads.interruptThread({ ...target, commandId: CommandId.make("interrupt") }),
      ),
      command: outcome(
        engine.dispatch({ type: "thread.archive", commandId: CommandId.make("archive"), threadId }),
      ),
    }).pipe(
      Effect.provideService(McpInvocationContext, scope),
      Effect.provideService(PeerSenderKeys, senderKeys),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("https://peer.example/mcp", { headers: { "x-api-key": proof } }),
        ),
      ),
    );
  };
});
const reached = {
  read: "ok",
  send: "ok",
  wait: "ok",
  interrupt: "ok",
  command: "ok",
};
const notFound = {
  read: "missing",
  send: "ThreadManagementThreadNotFoundError",
  wait: "ThreadManagementThreadNotFoundError",
  interrupt: "ThreadManagementThreadNotFoundError",
  command: "OrchestratorProjectionError",
};

it.effect("only uses the sender credential bound to the authenticated link and thread", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const grants = yield* crossWorkspaceGrants;
    yield* grants.ready;
    yield* grants.grant(remoteOrchestrator, "peer", seededGrant(remoteOrchestrator, "peer"));
    const approved = peerFrom(laptop, "full-access");
    const ordinary = {
      ...approved,
      client: {
        ...approved.client!,
        senderThread: { ...approved.client!.senderThread!, threadId: ordinaryPeerThread },
      },
    };
    const ops = yield* peerOps;
    expect(yield* ops(approved, companyThread)).toEqual(reached);
    expect(yield* ops(ordinary, companyThread, ordinaryCredential)).toEqual(notFound);
    expect(yield* ops(approved, companyThread, "")).toEqual(notFound);
    // The ordinary sender is authenticated on the same link. Its key cannot name the granted thread.
    expect(yield* ops(approved, companyThread, ordinaryCredential)).toEqual(notFound);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("refuses an agent's wait when its grant is revoked before the result", () =>
  Effect.gen(function* () {
    const grants = yield* crossWorkspaceGrants;
    yield* grants.ready;
    yield* grants.grant(orchestrator, undefined, seededGrant(orchestrator));
    const revokedDuringWait = yield* Ref.make(false);
    const reach = yield* setup(
      false,
      grants
        .revoke({ id: "wait-revoke", threadId: orchestrator, linkId: null })
        .pipe(Effect.orDie, Effect.andThen(Ref.set(revokedDuringWait, true))),
    );
    const result = yield* reach(orchestratorCaller);
    expect(result.read).toBe(true);
    expect(yield* Ref.get(revokedDuringWait)).toBe(true);
    expect(result.wait).toBe(false);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("refuses MCP wait output when access ends during result preparation", () =>
  Effect.gen(function* () {
    const allowed = yield* Ref.make(true);
    const mocks = yield* Layer.build(
      Layer.merge(
        Layer.mock(OrchestratorMcpService)({
          waitForThread: () =>
            Ref.set(allowed, false).pipe(
              Effect.as({
                threadId: companyThread,
                runId: null,
                timedOut: false,
                status: "idle",
                output: "result",
              }),
            ),
        }),
        Layer.mock(ThreadDiscovery)({ canWaitOn: () => Ref.get(allowed) }),
      ),
    );
    const service = scopeRelatedThreads(
      Context.get(mocks, OrchestratorMcpService),
      Option.some(Context.get(mocks, ThreadDiscovery)),
    );
    const refusal = yield* service
      .waitForThread(orchestratorCaller, { threadId: companyThread })
      .pipe(Effect.flip);
    expect(refusal.code).toBe("thread_not_found");
  }).pipe(Effect.scoped, withCompanyPolicy),
);

const peerAgent = ThreadId.make("peer-agent");
it.effect("lets an agent in a thread a peer link started discover only what that link may", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    // The agent's own thread sits in the company workspace, as a local caller's would.
    yield* recordScratchOwner(peerAgent, company.id);
    const agentShell = {
      ...liveThreadShell(peerAgent),
      projectId: scratch,
      linkOrigin: { sessionId: "peer", label: "Peer" },
    };
    const all = [...shells, agentShell];
    const mocks = yield* Layer.build(
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(all.find((shell) => shell.id === id) ?? null),
        listProjectThreads: () => Effect.succeed(all),
      }),
    );
    const [threads, , , discoverableItems] = yield* makeAgentWorkspaceThreads(
      Context.get(mocks, ThreadManagementService),
      {} as never,
      { listShells: () => Effect.succeed([]) },
    );
    const agent = caller({
      thread: {
        threadId: peerAgent,
        providerSessionId: "provider-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    const seen = Effect.gen(function* () {
      const listed = yield* threads.listProjectThreads({ includeSubagents: false });
      return {
        listed: listed.map((thread) => thread.id).includes(companyThread),
        read: (yield* threads.getThreadShell(companyThread)) !== null,
        items: yield* discoverableItems(agent, [[companyThread], [peerThread]]),
      };
    }).pipe(Effect.provideService(McpInvocationContext, agent));
    const asLink = { listed: false, read: false, items: [false, true] };
    expect(yield* seen).toEqual(asLink);
    // A grant naming the thread is a local caller's grant; this agent acts for the link.
    yield* (yield* crossWorkspaceGrants).grant(
      peerAgent,
      undefined,
      seededGrant(peerAgent, undefined),
    );
    expect(yield* seen).toEqual(asLink);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("reaches another workspace's thread from a Full access link only with its grant", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const ops = yield* peerOps;
    const grants = yield* crossWorkspaceGrants;
    const full = peerFrom(laptop, "full-access");
    const denied = ["read", "send", "wait", "interrupt", "command"].map(
      (op) => `Denied cross-workspace access ${op} company company`,
    );
    expect(yield* audited(ops(full, companyThread))).toEqual({ result: notFound, lines: denied });
    // A grant names the link and the thread; a local grant is no link grant.
    yield* grants.grant(remoteOrchestrator, undefined, seededGrant(remoteOrchestrator, undefined));
    yield* grants.grant(
      remoteOrchestrator,
      "another-link",
      seededGrant(remoteOrchestrator, "another-link"),
    );
    expect((yield* ops(full, companyThread)).send).toBe("ThreadManagementThreadNotFoundError");
    yield* grants.grant(remoteOrchestrator, "peer", seededGrant(remoteOrchestrator, "peer"));
    const granted = yield* audited(ops(full, companyThread));
    expect(granted.result).toEqual(reached);
    expect(granted.lines).toEqual(denied.map((line) => line.replace("Denied", "Granted")));
    expect((yield* grants.listLinks).find((row) => row.linkId === "peer")?.title).toBe("Plan");
    // A call made for no thread of the linking side matches no grant.
    expect(yield* ops(peer("full-access"), companyThread)).toEqual(notFound);
    // Discovery is unchanged: a grant reaches threads by ID, it does not list them.
    expect(yield* ops(full, peerThread)).toEqual(reached);
    yield* grants.revoke({ id: "linked-revoke", threadId: remoteOrchestrator, linkId: "peer" });
    expect(yield* ops(full, companyThread)).toEqual(notFound);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("never lets another link that names the same environment use a link's grant", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const ops = yield* peerOps;
    const grants = yield* crossWorkspaceGrants;
    yield* seedLink("peer", "T3 Code · Laptop", laptop);
    yield* seedLink("impostor", "T3 Code · Other", laptop);
    yield* grants.grant(remoteOrchestrator, "peer", seededGrant(remoteOrchestrator, "peer"));
    expect(yield* ops(peerFrom(laptop, "full-access"), companyThread)).toEqual(reached);
    // Same environment and thread in its header, but a link no person granted.
    expect(yield* ops(peerFrom(laptop, "full-access", "impostor"), companyThread)).toEqual(
      notFound,
    );
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("denies when the grants cannot be read, and says so", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const ops = yield* peerOps;
    const sql = yield* SqlClient.SqlClient;
    yield* (yield* crossWorkspaceGrants).grant(
      remoteOrchestrator,
      "peer",
      seededGrant(remoteOrchestrator, "peer"),
    );
    yield* sql`DROP TABLE banneret_cross_workspace_link_grants`;
    yield* sql`CREATE TABLE banneret_cross_workspace_link_grants (other TEXT)`;
    const { result, lines } = yield* audited(ops(peerFrom(laptop, "full-access"), companyThread));
    expect(result).toEqual(notFound);
    expect(lines[0]).toBe(
      "Denied cross-workspace access: the grants could not be read read company company",
    );
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("logs a below-Full link's denials, which no grant widens", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const ops = yield* peerOps;
    yield* (yield* crossWorkspaceGrants).grant(
      remoteOrchestrator,
      "peer",
      seededGrant(remoteOrchestrator, "peer"),
    );
    const limited = yield* audited(ops(peerFrom(laptop, "approval-required"), companyThread));
    expect(limited).toEqual({
      result: notFound,
      lines: ["read", "send", "wait", "interrupt", "command"].map(
        (op) => `Denied cross-workspace access ${op} company company`,
      ),
    });
    expect(yield* ops(peerFrom(laptop, "approval-required"), peerThread)).toEqual(reached);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect(
  "tells a read-only link why a thread it did not start is refused, without grant policy",
  () =>
    Effect.gen(function* () {
      yield* ownWorkspaces;
      const ops = yield* peerOps;
      const refusalFor = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const refusal = yield* Ref.make<"unconfirmed" | "access" | "agent" | undefined>(
            undefined,
          );
          const result = yield* ops(peerFrom(laptop, "read-only"), threadId).pipe(
            Effect.provideService(PeerThreadCall, {
              sessionId: "peer",
              target: threadId,
              list: false,
              refusal,
            }),
          );
          return { read: result.read, refusal: yield* Ref.get(refusal) };
        });
      expect(yield* refusalFor(companyThread)).toEqual({ read: "missing", refusal: "access" });
      expect(yield* refusalFor(peerThread)).toEqual({ read: "ok", refusal: undefined });
    }).pipe(
      Effect.provide(testLayer),
      Effect.scoped,
      Effect.provideService(WorkspacePolicySource, () => ({})),
    ),
);

it.effect("shows a context transfer only when the caller reaches both of its threads", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    yield* grantTo(grantedThread);
    const transfer = (id: string, sourceThreadId: ThreadId, targetThreadId: ThreadId) => ({
      id,
      sourceThreadId,
      targetThreadId,
      status: "completed",
    });
    const mocks = yield* Layer.build(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed(shells.find((shell) => shell.id === id) ?? null),
          getProjectThreadRecords: () =>
            Effect.succeed({
              contextTransfers: [
                transfer("into-company", peerThread, companyThread),
                transfer("within-link", peerThread, peerThread),
              ],
            } as never),
        }),
        Layer.mock(OrchestratorV2)({}),
      ),
    );
    const [threads] = yield* makeAgentWorkspaceThreads(
      Context.get(mocks, ThreadManagementService),
      Context.get(mocks, OrchestratorV2),
      { listShells: () => Effect.succeed([]) },
    );
    const transfers = (scope: McpInvocationScope) =>
      threads
        .getProjectThreadRecords({ threadId: peerThread, projectId: scratch }, ["contextTransfers"])
        .pipe(
          Effect.map((records) =>
            (
              records as unknown as { contextTransfers: ReadonlyArray<{ id: string }> }
            ).contextTransfers.map((row) => row.id),
          ),
          Effect.provideService(McpInvocationContext, scope),
        );
    expect(yield* transfers(peerFrom(laptop, "full-access"))).toEqual(["within-link"]);
    expect(yield* transfers(granted)).toEqual(["into-company", "within-link"]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

/** A thread service that records every change that reaches it. */
const recordingThreads = (touched: Array<string>) => {
  const touch =
    (name: string) =>
    <A>(value: A) =>
    (input: unknown) =>
      Effect.sync(() => {
        const threadId =
          typeof input === "string" ? input : (input as { readonly threadId: string }).threadId;
        touched.push(`${name} ${threadId}`);
        return value;
      });
  return Layer.mergeAll(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id: ThreadId) =>
        Effect.succeed(shells.find((shell) => shell.id === id) ?? null),
      sendToThread: touch("send")({ delivery: "queued" } as ThreadManagementSendResult),
      waitForThread: touch("wait")({ run: null, timedOut: false } as never),
      interruptThread: touch("interrupt")({ type: "no_active_run" } as never),
      dispatch: touch("dispatch")({ sequence: 0 } as never),
      stopWorkflow: touch("stopWorkflow")(undefined),
      forceStopThread: touch("forceStopThread")({} as never),
      awaitBackgroundTasks: touch("awaitBackgroundTasks")({ matched: [], unmatched: [] }),
      submitRunOutput: touch("submitRunOutput")({} as never),
      settleAfterRun: touch("settleAfterRun")(undefined),
      settleThread: touch("settleThread")({ sequence: 0 }),
      stopDelegatedTasks: touch("stopDelegatedTasks")(undefined),
      ensureLegacyTranscript: touch("ensureLegacyTranscript")(undefined),
    } as never),
    Layer.mock(OrchestratorV2)({}),
  );
};

it.effect("ends every change to a thread a linked peer cannot reach before it touches it", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const touched: Array<string> = [];
    const mocks = yield* Layer.build(recordingThreads(touched));
    const [threads] = yield* makeAgentWorkspaceThreads(
      Context.get(mocks, ThreadManagementService),
      Context.get(mocks, OrchestratorV2),
      { listShells: () => Effect.succeed([]) },
    );
    const changes = (threadId: ThreadId) => {
      const target = { threadId, projectId: scratch };
      const commandId = CommandId.make("change");
      return [
        threads.sendToThread({
          ...target,
          commandId,
          messageId: MessageId.make("hello"),
          text: "Hello",
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
        }),
        threads.waitForThread({ ...target, timeoutMs: 1 }),
        threads.interruptThread({ ...target, commandId }),
        threads.dispatch({ type: "thread.archive", commandId, threadId }),
        threads.stopWorkflow({ threadId, subagentId: "workflow" as never }),
        threads.forceStopThread({ threadId }),
        threads.awaitBackgroundTasks({ threadId, taskIds: [], awaited: true }),
        threads.submitRunOutput({ threadId, commandId, json: "{}" }),
        threads.settleAfterRun({ ...target, runId: RunId.make("run") }),
        threads.settleThread({ threadId, commandId, byOwnAgent: false }),
        threads.stopDelegatedTasks({ threadId, commandId }),
        threads.ensureLegacyTranscript(threadId),
      ].map((change) =>
        Effect.isSuccess(change as Effect.Effect<unknown, { readonly _tag: string }>),
      );
    };
    const senderKeys = {
      incoming: [
        {
          sessionId: "peer",
          threadId: remoteOrchestrator,
          digest: yield* peerDigest(peerCredential),
        },
      ],
      outgoing: [],
    };
    const run = (scope: McpInvocationScope, threadId: ThreadId) =>
      Effect.all(changes(threadId)).pipe(
        Effect.provideService(McpInvocationContext, scope),
        Effect.provideService(PeerSenderKeys, senderKeys),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("https://peer.example/mcp", { headers: { "x-api-key": peerCredential } }),
          ),
        ),
      );
    // Denied: every change fails, and none reaches the thread service.
    expect(yield* run(peerFrom(laptop, "full-access"), companyThread)).toEqual(
      Array.from({ length: 12 }, () => false),
    );
    expect(yield* run(peerFrom(laptop, "approval-required"), companyThread)).toEqual(
      Array.from({ length: 12 }, () => false),
    );
    expect(touched).toEqual([]);
    // The link's own thread, and a granted one, go through.
    expect((yield* run(peerFrom(laptop, "full-access"), peerThread)).every(Boolean)).toBe(true);
    expect(touched).toContain(`stopWorkflow ${peerThread}`);
    yield* (yield* crossWorkspaceGrants).grant(
      remoteOrchestrator,
      "peer",
      seededGrant(remoteOrchestrator, "peer"),
    );
    expect((yield* run(peerFrom(laptop, "full-access"), companyThread)).every(Boolean)).toBe(true);
    expect(touched).toContain(`stopWorkflow ${companyThread}`);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

const StopToolkit = Toolkit.make(
  Tool.make("t3_workflow_stop", {
    parameters: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Struct({}),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext, ThreadManagementService],
  }),
);

it.effect("answers a denied workflow stop with thread_not_found before the stop runs", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    const touched: Array<string> = [];
    const mocks = yield* Layer.build(recordingThreads(touched));
    const [threads] = yield* makeAgentWorkspaceThreads(
      Context.get(mocks, ThreadManagementService),
      Context.get(mocks, OrchestratorV2),
      { listShells: () => Effect.succeed([]) },
    );
    // As the orchestrator toolkit declares it: a write naming the thread it stops.
    const handlers = McpToolAccess.toLayer(StopToolkit, {
      t3_workflow_stop: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          ThreadManagementService.pipe(
            Effect.flatMap((service) =>
              service.stopWorkflow({ threadId: input.threadId, subagentId: "workflow" as never }),
            ),
            Effect.as({}),
            Effect.orDie,
          ),
      ),
    });
    const stop = (scope: McpInvocationScope, threadId: ThreadId) =>
      StopToolkit.pipe(
        Effect.flatMap((built) => built.handle("t3_workflow_stop", { threadId })),
        Stream.unwrap,
        Stream.run(Sink.last()),
        Effect.flatMap(Effect.fromOption),
        Effect.map(({ result }) => result),
        Effect.provide(McpToolAccess.HandlersLayer.layer(handlers)),
        Effect.provideService(McpInvocationContext, scope),
        Effect.provideService(ThreadManagementService, threads),
      );
    expect(yield* stop(peerFrom(laptop, "full-access"), companyThread)).toMatchObject({
      code: "thread_not_found",
    });
    expect(touched).toEqual([]);
    // A thread that does not exist answers the same, and the stop never runs either.
    expect(yield* stop(cli, ThreadId.make("missing"))).toMatchObject({ code: "thread_not_found" });
    expect(touched).toEqual([]);
    expect(yield* stop(peerFrom(laptop, "full-access"), peerThread)).toEqual({});
    expect(touched).toEqual([`stopWorkflow ${peerThread}`]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("leaves local callers' reach to the local rules", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    yield* grantTo(grantedThread);
    const ops = yield* peerOps;
    yield* (yield* crossWorkspaceGrants).grant(
      remoteOrchestrator,
      "peer",
      seededGrant(remoteOrchestrator, "peer"),
    );
    expect(yield* ops(granted, companyThread)).toEqual(reached);
    expect(yield* ops(orchestratorCaller, companyThread)).toEqual(notFound);
    expect(yield* ops(orchestratorCaller, personalThread)).toEqual(reached);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("lists and revokes linked threads' grants for Settings, which cannot grant", () =>
  Effect.gen(function* () {
    const grants = yield* crossWorkspaceGrants;
    yield* grants.ready;
    yield* seedLink("peer", "T3 Code · Laptop", laptop);
    yield* seedLink("only-incoming", "Another computer");
    yield* bindPeerLinkEnvironment("only-incoming", {
      peerLink: true,
      redirectUri: "http://127.0.0.1/t3code-peer-link",
    });
    yield* grants.grant(remoteOrchestrator, "peer", seededGrant(remoteOrchestrator, "peer"));
    yield* grants.grant(orchestrator, undefined, seededGrant(orchestrator, undefined));
    // A session the CLI issued, which an agent with a shell could hold, never revokes.
    const agentSession = yield* crossWorkspaceRpcHandlers(Effect.succeed(false));
    const refused = yield* Effect.flip(
      agentSession[CROSS_WORKSPACE_WS_METHODS.act]({
        kind: "revoke",
        linkId: "peer",
        threadId: remoteOrchestrator,
      }),
    );
    expect(refused.message).toMatch(/Only a person/);
    expect((yield* agentSession[CROSS_WORKSPACE_WS_METHODS.list]()).incoming).toEqual([]);
    expect((yield* grants.listLinks).length).toBe(1);
    const handlers = yield* crossWorkspaceRpcHandlers(Effect.succeed(true));
    expect((yield* handlers[CROSS_WORKSPACE_WS_METHODS.list]()).incoming).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ linkId: "only-incoming", label: "Another computer" }),
        expect.objectContaining({ linkId: "peer", environmentId: laptop }),
      ]),
    );
    expect((yield* handlers[CROSS_WORKSPACE_WS_METHODS.list]()).grants).toEqual([
      {
        linkId: "peer",
        linkLabel: "T3 Code · Laptop",
        environmentId: laptop,
        environmentLabel: null,
        threadId: remoteOrchestrator,
        title: null,
      },
    ]);
    yield* handlers[CROSS_WORKSPACE_WS_METHODS.act]({
      kind: "revoke",
      linkId: "peer",
      threadId: remoteOrchestrator,
    });
    expect((yield* handlers[CROSS_WORKSPACE_WS_METHODS.list]()).grants).toEqual([]);
    expect(yield* grants.list).toEqual([orchestrator]);
    // Settings has no grant call: it answers the CLI's requests, and revoking needs access rights.
    expect(Object.keys(handlers).toSorted()).toEqual(
      Object.values(CROSS_WORKSPACE_WS_METHODS).toSorted(),
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[CROSS_WORKSPACE_WS_METHODS.list]).toBe(AuthAccessReadScope);
    expect(CLIENT_GUARDED_RPC_SCOPES[CROSS_WORKSPACE_WS_METHODS.act]).toBe(AuthAccessWriteScope);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("lists no grant while policy is off, and deletes what an ended link left behind", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { grants, requests } = yield* withRequests;
    yield* grants.ready;
    const titled = ThreadId.make("titled-thread");
    yield* seedLink("ended", "Old link", laptop);
    yield* seedLink("live", "Live link", laptop);
    yield* seedLink("expired", "Expired link", laptop);
    yield* seedLink("lapsed", "Lapsed link", laptop);
    yield* sql`UPDATE auth_sessions SET revoked_at = issued_at WHERE session_id = 'ended'`;
    const now = yield* DateTime.now;
    const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
    yield* sql`UPDATE auth_sessions SET expires_at = ${daysAgo(8)} WHERE session_id = 'expired'`;
    yield* sql`UPDATE auth_sessions SET expires_at = ${daysAgo(6)} WHERE session_id = 'lapsed'`;
    // A revoke removes its grant at once and leaves a request, so those two get a thread of their own.
    const revoked = ThreadId.make("revoked-thread");
    const grant = (threadId: ThreadId, linkId: string) =>
      grants.grant(threadId, linkId, seededGrant(threadId, linkId));
    yield* grant(remoteOrchestrator, "expired");
    yield* grant(remoteOrchestrator, "lapsed");
    yield* grant(revoked, "lapsed");
    const lapsed = yield* requests.ask("revoke", revoked, "lapsed");
    yield* grant(remoteOrchestrator, "ended");
    yield* grant(titled, "ended");
    yield* grants.noteLinkTitle("ended", titled, "Plan the release");
    yield* grant(remoteOrchestrator, "live");
    yield* grant(revoked, "ended");
    yield* requests.ask("grant", remoteOrchestrator, "ended");
    const saved = yield* requests.ask("revoke", revoked, "ended");
    const live = yield* requests.ask("grant", remoteOrchestrator, "live");

    const handlers = yield* crossWorkspaceRpcHandlers(Effect.succeed(true));
    const list = handlers[CROSS_WORKSPACE_WS_METHODS.list];
    const dormant = yield* list();
    expect(dormant).toMatchObject({
      grantsEnabled: false,
      grants: [],
      requests: [],
      waiting: 0,
    });
    expect((yield* grants.listLinks).length).toBe(5);
    // A session that is not a person is counted only what a live link holds, and deletes nothing.
    const agent = yield* crossWorkspaceRpcHandlers(Effect.succeed(false));
    expect(yield* agent[CROSS_WORKSPACE_WS_METHODS.list]().pipe(withCompanyPolicy)).toMatchObject({
      person: false,
      waiting: 1,
    });
    expect((yield* grants.listLinks).length).toBe(5);
    expect(yield* requests.state(saved)).toBe("pending");
    const result = yield* list().pipe(withCompanyPolicy);
    expect(result.grantsEnabled).toBe(true);
    expect(result.grants.map(({ linkId, title }) => [linkId, title])).toEqual([["live", null]]);
    expect(result.requests.map(({ id }) => id)).toEqual([live]);
    expect(result.waiting).toBe(1);
    // A link that expired within the week is hidden, not deleted.
    expect((yield* grants.listLinks).map(({ linkId }) => linkId)).toEqual(["lapsed", "live"]);
    expect(yield* requests.state(saved)).toBeUndefined();
    expect(yield* requests.state(lapsed)).toBe("pending");
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("gives agents no MCP tool that grants", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const roots = ["../mcp", "./agents"].map((dir) => path.join(import.meta.dirname, dir));
    let scanned = 0;
    for (const root of roots) {
      for (const file of yield* fs.readDirectory(root, { recursive: true })) {
        if (!file.endsWith(".ts") || file.includes(".test.")) continue;
        scanned += 1;
        const source = yield* fs.readFileString(path.join(root, file));
        expect(source, file).not.toMatch(/crossWorkspace(\.ts|Cli|Grants)/);
      }
    }
    expect(scanned).toBeGreaterThan(20);
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

const settled = (threadId: ThreadId, parentThreadId: ThreadId | null = null): MilestoneEvent => ({
  id: MilestoneId.make(`settled:${threadId}:${parentThreadId}`),
  type: "thread.run_settled",
  occurredAt: "2026-12-01T00:00:00.000Z",
  projectId: scratch,
  threadId,
  parentThreadId,
  actor: { type: "agent" },
  isSubagentChild: parentThreadId !== null,
  runId: RunId.make(`run:${threadId}`),
  outcome: "completed",
});
const workflowEnded: MilestoneEvent = {
  id: MilestoneId.make("workflow"),
  type: "workflow.run_ended",
  occurredAt: "2026-12-01T00:00:00.000Z",
  projectId: null,
  threadId: null,
  parentThreadId: null,
  actor: { type: "system" },
  isSubagentChild: false,
  workflowRunId: "run",
  workflow: "review",
  runTitle: "Review",
  parentWorkflowRunId: null,
  outcome: "completed",
  detail: null,
};
const milestones = [
  settled(companyThread),
  settled(personalThread),
  settled(peerThread),
  // A visible thread under a parent the caller cannot see still names that parent.
  settled(peerThread, companyThread),
  workflowEnded,
];

it.effect("shows outside clients milestones only for threads they may discover", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    yield* grantTo(grantedThread);
    const hub = Context.get(yield* scopedServices, MilestoneHub.MilestoneHub);
    const following = (scope: McpInvocationScope) =>
      hub
        .follow({ cursor: null, filter: { includeSubagentChildren: true } })
        .pipe(Effect.provideService(McpInvocationContext, scope));
    // Streams are read after their request ends, as a webhook's are.
    const peerStream = yield* following(peer("full-access"));
    const localStream = yield* following(orchestratorCaller);
    // An OAuth client is the usual local reader of these events: it has no thread.
    const outsideStream = yield* following(outsideAgent);
    const { cursor } = yield* hub.read({ cursor: null, limit: 10 });
    yield* Effect.forEach(milestones, hub.publish, { discard: true });
    const polled = (scope?: McpInvocationScope) => {
      const read = hub.read({ cursor, limit: 10, filter: { includeSubagentChildren: true } });
      return (scope ? read.pipe(Effect.provideService(McpInvocationContext, scope)) : read).pipe(
        Effect.map((page) => page.events.map(({ event }) => event.id)),
      );
    };
    const shown = (stream: typeof peerStream) =>
      Stream.runCollect(Stream.take(stream.items, milestones.length)).pipe(
        Effect.map((items) =>
          [...items].flatMap((item) => (item._tag === "Milestone" ? [item.event.id] : [])),
        ),
      );
    const [company, personal, peerWork, peerChild, workflow] = milestones.map((m) => m.id);
    expect(yield* polled(peer("full-access"))).toEqual([peerWork]);
    expect(yield* polled(peer("approval-required"))).toEqual([peerWork]);
    expect(yield* shown(peerStream)).toEqual([peerWork]);
    expect(yield* polled(orchestratorCaller)).toEqual([personal, peerWork, workflow]);
    expect(yield* shown(localStream)).toEqual([personal, peerWork, workflow]);
    expect(yield* polled(outsideAgent)).toEqual([personal, peerWork, workflow]);
    expect(yield* shown(outsideStream)).toEqual([personal, peerWork, workflow]);
    expect(yield* polled(granted)).toEqual([company, personal, peerWork, peerChild, workflow]);
    expect(yield* polled()).toEqual([]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

const remoteThread = ThreadId.make("remote");
/** The discovery check alone, over the same thread mocks. */
const discoveryLayer = scopedThreads.pipe(
  Layer.provide(threadMocks),
  Layer.provide(Layer.mock(ProjectService)({ listShells: () => Effect.succeed([]) })),
  Layer.provide(Layer.mock(ThreadSearch)({})),
);
const grantOrchestrator = Effect.flatMap(crossWorkspaceGrants, (grants) =>
  grants.grant(orchestrator, undefined, seededGrant(orchestrator, undefined)),
);
const asCaller =
  (scope?: McpInvocationScope) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    scope ? effect.pipe(Effect.provideService(McpInvocationContext, scope)) : effect;

it.effect("lists scheduled tasks only when the caller may discover their thread", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    yield* grantTo(grantedThread);
    const task = (id: string, threadId: ThreadId | null) =>
      ({ id, title: id, prompt: id, projectId: scratch, threadId }) as unknown as ScheduledTask;
    const tasks = [
      task("company", companyThread),
      task("personal", personalThread),
      task("peer", peerThread),
      task("remote", remoteThread),
      task("unbound", null),
    ];
    const created: Array<ScheduledTask> = [];
    const service = Context.get(
      yield* Layer.build(
        scopedScheduledTasks.pipe(
          Layer.provide(discoveryLayer),
          Layer.provide(
            Layer.mock(ScheduledTaskService)({
              list: () => Effect.succeed({ tasks: [...tasks, ...created] }),
              upsert: () =>
                Effect.sync(() => {
                  const made = task(`made-by-${created.length}`, null);
                  created.push(made);
                  return { task: made };
                }),
            }),
          ),
        ),
      ),
      ScheduledTaskService,
    );
    const listed = (scope?: McpInvocationScope) =>
      service.list().pipe(
        asCaller(scope),
        Effect.map((result) => result.tasks.map((shown) => shown.id)),
      );
    const every = tasks.map((shown) => shown.id);
    expect(yield* listed(peer("full-access"))).toEqual(["peer"]);
    expect(yield* listed(peer("approval-required"))).toEqual(["peer"]);
    expect(yield* listed(orchestratorCaller)).toEqual(["personal", "peer", "unbound"]);
    expect(yield* listed()).toEqual([]);
    expect(yield* listed(granted)).toEqual(every);
    // A task bound to no thread is found by who created it: a link finds its own, and a local
    // caller those created from its workspace.
    const create = (scope: McpInvocationScope) => service.upsert({} as never).pipe(asCaller(scope));
    const companyCaller = caller({
      thread: {
        threadId: companyThread,
        providerSessionId: "provider-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    yield* create(peer("full-access"));
    yield* create(companyCaller);
    expect(yield* listed(peer("full-access"))).toEqual(["peer", "made-by-0"]);
    expect(yield* listed(orchestratorCaller)).toEqual(["personal", "peer", "unbound", "made-by-0"]);
    expect(yield* listed(companyCaller)).toEqual(["company", "made-by-1"]);
    yield* grantOrchestrator;
    expect(yield* listed(orchestratorCaller)).toEqual([...every, "made-by-0", "made-by-1"]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect(
  "shows workflow runs and questions only when every thread they name is discoverable",
  () =>
    Effect.gen(function* () {
      yield* ownWorkspaces;
      yield* grantTo(grantedThread);
      const step = (threadId: ThreadId, environmentId: string | null = null) => ({
        name: "agent",
        kind: "agent" as const,
        status: "completed" as const,
        attempts: 1,
        detail: null,
        threadId,
        environmentId,
        result: `reply from ${threadId}`,
        said: null,
        startedAt: "2026-12-01T00:00:00.000Z",
        endedAt: null,
      });
      const run = (
        runId: string,
        steps: ReadonlyArray<ReturnType<typeof step>>,
        about?: ThreadId,
      ) =>
        ({
          run: {
            runId,
            ...(about === undefined
              ? {}
              : {
                  subject: {
                    kind: "thread",
                    key: about,
                    address: { threadId: about },
                    title: about,
                    url: null,
                  },
                }),
          },
          steps,
          references: [],
          questions: [],
        }) as unknown as WorkflowRunDetail & { readonly questions: readonly [] };
      const runs = [
        run("company", [step(companyThread)]),
        run("peer", [step(peerThread)]),
        run("plain", []),
        run("remote", [step(remoteThread, "elsewhere")]),
        run("about-company", [], companyThread),
        // A run whose own steps name nothing, over a child run in the company thread.
        run("parent", []),
        run("child", [step(companyThread)]),
      ];
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE workflow_runs (run_id TEXT PRIMARY KEY, parent_run_id TEXT)`;
      yield* sql`INSERT INTO workflow_runs (run_id, parent_run_id) VALUES
        ('parent', NULL), ('child', 'parent')`;
      const questions = runs.map(
        ({ run }) => ({ runId: run.runId }) as unknown as WorkflowQuestion,
      );
      const cancelled: Array<string> = [];
      const workflows = Context.get(
        yield* Layer.build(
          scopedWorkflows.pipe(
            Layer.provide(discoveryLayer),
            Layer.provide(
              Layer.mock(Workflows.Workflows)({
                get: (runId) => {
                  const found = runs.find((detail) => detail.run.runId === runId);
                  return found
                    ? // The fixture leaves out fields the scoping never reads.
                      Effect.succeed(found as never)
                    : Effect.fail(new Workflows.WorkflowRunNotFoundError({ runId }));
                },
                list: () => Effect.succeed(runs.map((detail) => detail.run)),
                about: () => Effect.succeed({ runs: runs.map((detail) => detail.run), questions }),
                questions: Effect.succeed(questions),
                cancel: (runId) => Effect.sync(() => void cancelled.push(runId)),
              }),
            ),
          ),
        ),
        Workflows.Workflows,
      );
      const shown = (scope?: McpInvocationScope) =>
        Effect.gen(function* () {
          const listed = (yield* workflows.list()).map(({ runId }) => runId);
          const asked = (yield* workflows.questions).map(({ runId }) => runId);
          const about = yield* workflows.about({ subject: companyThread });
          const read = yield* Effect.forEach(runs, ({ run }) =>
            workflows.get(run.runId).pipe(Effect.isSuccess),
          );
          expect(asked).toEqual(listed);
          expect(about.runs.map(({ runId }) => runId)).toEqual(listed);
          expect(about.questions.map(({ runId }) => runId)).toEqual(listed);
          expect(runs.filter((_, index) => read[index]).map(({ run }) => run.runId)).toEqual(
            listed,
          );
          return listed;
        }).pipe(asCaller(scope));
      const every = runs.map(({ run }) => run.runId);
      expect(yield* shown(peer("full-access"))).toEqual(["peer"]);
      expect(yield* shown(orchestratorCaller)).toEqual(["peer", "plain"]);
      // A run the caller cannot see is not changed either.
      const cancel = (runId: string) =>
        workflows.cancel(runId).pipe(asCaller(orchestratorCaller), Effect.isSuccess);
      expect([yield* cancel("company"), yield* cancel("peer")]).toEqual([false, true]);
      expect(cancelled).toEqual(["peer"]);
      expect(yield* shown()).toEqual([]);
      expect(yield* shown(granted)).toEqual(every);
      yield* grantOrchestrator;
      expect(yield* shown(orchestratorCaller)).toEqual(every);
    }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("leaves out related thread ids the caller may not discover", () =>
  Effect.gen(function* () {
    yield* ownWorkspaces;
    yield* grantTo(grantedThread);
    const discovery = Context.get(yield* Layer.build(discoveryLayer), ThreadDiscovery);
    const related = (threadId: ThreadId, parentThreadId: ThreadId) => ({
      threadId,
      parentThreadId,
      pendingBackgroundTasks: [
        { taskId: "hidden", kind: "subagent" as const, childThreadId: companyThread },
        { taskId: "own", kind: "subagent" as const, childThreadId: peerThread },
      ],
    });
    const upstream = {
      listThreads: () =>
        Effect.succeed({
          threads: [related(peerThread, companyThread), related(personalThread, remoteThread)],
        }),
      readThread: () =>
        Effect.succeed({
          thread: related(peerThread, companyThread),
          // Copied items name the thread they were forked from.
          items: [
            { senderThreadId: companyThread, sourceThreadId: companyThread },
            { senderThreadId: peerThread, sourceThreadId: peerThread },
          ],
        }),
    } as unknown as OrchestratorMcpService["Service"];
    expect(scopeRelatedThreads(upstream, Option.none())).toBe(upstream);
    const service = scopeRelatedThreads(upstream, Option.some(discovery));
    const shown = (scope: McpInvocationScope) =>
      Effect.gen(function* () {
        const { threads } = yield* service.listThreads(scope, {} as never);
        const read = yield* service.readThread(scope, {} as never);
        return {
          parents: threads.map((thread) => thread.parentThreadId),
          children: threads[0]?.pendingBackgroundTasks?.map((task) => task.childThreadId),
          readParent: read.thread.parentThreadId,
          readChildren: read.thread.pendingBackgroundTasks?.map((task) => task.childThreadId),
          senders: read.items.map((item) => item.senderThreadId),
          sources: read.items.map((item) => item.sourceThreadId),
        };
      });
    const redacted = {
      parents: [null, null],
      children: [undefined, peerThread],
      readParent: null,
      readChildren: [undefined, peerThread],
      senders: [undefined, peerThread],
      // A hidden fork source reads as the thread itself.
      sources: [peerThread, peerThread],
    };
    const unchanged = {
      parents: [companyThread, remoteThread],
      children: [companyThread, peerThread],
      readParent: companyThread,
      readChildren: [companyThread, peerThread],
      senders: [companyThread, peerThread],
      sources: [companyThread, peerThread],
    };
    expect(yield* shown(peer("full-access"))).toEqual(redacted);
    expect(yield* shown(orchestratorCaller)).toEqual(redacted);
    expect(yield* shown(granted)).toEqual(unchanged);
    yield* grantOrchestrator;
    expect(yield* shown(orchestratorCaller)).toEqual(unchanged);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

const makeReceiptFixtureHome = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const prefix = "cross-workspace-cli-";
  if (yield* HostProcess.isWindows) return yield* fs.makeTempDirectoryScoped({ prefix });

  const path = yield* Path.Path;
  const userId = yield* HostProcess.UserId;
  const temp = yield* fs.realPath(NodeOS.tmpdir());
  // A non-sticky shared ancestor can let another account replace the private fixture.
  let safeBase = temp;
  for (
    let directory = temp;
    directory !== path.dirname(directory);
    directory = path.dirname(directory)
  ) {
    const { mode, uid } = yield* fs.stat(directory);
    const owner = Option.getOrUndefined(uid);
    if (owner === userId && (mode & 0o077) === 0) safeBase = temp;
    else if ((owner !== 0 && owner !== userId) || ((mode & 0o022) !== 0 && (mode & 0o1000) === 0))
      safeBase = path.dirname(directory);
  }
  const writable = yield* fs.access(safeBase, { writable: true }).pipe(Effect.isSuccess);
  const directory = writable ? safeBase : yield* HostProcess.HomeDirectory;
  return yield* fs.makeTempDirectoryScoped({ directory, prefix });
});

it.effect(
  "asks for grants and revokes through the CLI, and applies them only when a person confirms",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const windows = yield* HostProcess.isWindows;
      const home = yield* makeReceiptFixtureHome();
      const run = (...args: string[]) =>
        Command.runWith(crossWorkspaceCommand, { version: "0.0.0" })([
          ...args,
          "--base-dir",
          home,
        ]).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      const defaultReceiptPath = Effect.map(TestConsole.logLines, (lines) => {
        const printed = lines.at(-1);
        const path =
          typeof printed === "string"
            ? /Withdrawal receipt saved to (.+)$/.exec(printed)?.[1]
            : undefined;
        if (path === undefined) throw new Error("The CLI did not report a receipt file.");
        return path;
      });
      const withStdin = (input: string, terminal = false) =>
        Effect.provide(
          Stdio.layerTest({
            stdin: Stream.make(new TextEncoder().encode(input)),
            stdinIsTerminal: Effect.succeed(terminal),
          }),
        );
      // A person's answer to every open request, made as the app would: only this changes a grant.
      const answerAll = (decision: "confirm" | "decline") =>
        Effect.gen(function* () {
          const database = (yield* fs.readDirectory(home, { recursive: true })).find((file) =>
            file.endsWith("statev2.sqlite"),
          );
          yield* Effect.gen(function* () {
            const requests = yield* personRequests;
            yield* requests.ready;
            for (const open of yield* requests.pending())
              yield* requests.decide(
                open.id,
                decision,
                shownOf(open),
                () => Effect.undefined,
                testProof,
              );
          }).pipe(
            Effect.provide(NodeSqliteClient.layer({ filename: `${home}/${database}` })),
            Effect.scoped,
          );
        });
      const withoutPolicy = Effect.provideService(WorkspacePolicySource, () => undefined);
      yield* run("grant", "no-policy").pipe(withoutPolicy);
      expect((yield* TestConsole.logLines).at(-1)).toBe("Cross-workspace approval is disabled.");
      yield* run("list").pipe(withoutPolicy);
      expect(yield* TestConsole.logLines).toContain(
        "Local agents can reach threads in every local workspace.",
      );
      const listed0 = (yield* TestConsole.logLines).length;
      yield* run("grant", "withdraw-me");
      const defaultPath = yield* defaultReceiptPath;
      const directory = path.join(yield* fs.realPath(home), "userdata", "receipts");
      expect(path.dirname(defaultPath)).toBe(directory);
      if (!windows) {
        const stat = yield* fs.stat(directory);
        expect(stat.mode & 0o777).toBe(0o700);
        expect(Option.getOrUndefined(stat.uid)).toBe(yield* HostProcess.UserId);
        expect((yield* fs.stat(defaultPath)).mode & 0o777).toBe(0o600);
      }
      const receipt = yield* fs.readFileString(defaultPath);
      const id = receipt.split(".")[0]!;
      expect(receipt).not.toBe(id);
      expect(yield* Effect.flip(run("grant", "--cancel").pipe(withStdin(id)))).toBeDefined();
      expect(yield* Effect.flip(run("revoke", "--cancel").pipe(withStdin(receipt)))).toBeDefined();
      expect(
        yield* Effect.flip(run("grant", "--cancel").pipe(withStdin(receipt, true))),
      ).toBeDefined();
      yield* run("grant", "--cancel").pipe(withStdin(receipt));
      expect((yield* TestConsole.logLines).at(-1)).toBe("Request withdrawn.");
      expect(yield* Effect.flip(run("grant", "--cancel").pipe(withStdin(receipt)))).toBeDefined();

      expect(yield* fs.exists(defaultPath)).toBe(false);

      const customPath = path.join(home, "private receipt");
      expect(
        yield* Effect.flip(run("grant", "withdraw-from-file", "--receipt-file", customPath)),
      ).toMatchObject({ detail: "Use --receipt-file only with --cancel." });
      expect(yield* fs.exists(customPath)).toBe(false);
      yield* run("grant", "withdraw-from-file");
      const storedPath = yield* defaultReceiptPath;
      const fileReceipt = yield* fs.readFileString(storedPath);
      const beforeDuplicate = yield* fs.readDirectory(directory);
      yield* run("grant", "withdraw-from-file");
      expect(yield* fs.readDirectory(directory)).toEqual(beforeDuplicate);
      yield* fs.writeFileString(customPath, fileReceipt, { mode: 0o600 });
      const invalid = { detail: "The receipt file must be a regular file within the size limit." };
      if (!windows) {
        const symlink = path.join(home, "linked receipt");
        yield* fs.symlink(storedPath, symlink);
        expect(
          yield* Effect.flip(run("grant", "--cancel", "--receipt-file", symlink)),
        ).toMatchObject(invalid);
        const fifo = path.join(home, "receipt pipe");
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        expect(yield* spawner.exitCode(ChildProcess.make("mkfifo", [fifo]))).toBe(0);
        expect(yield* Effect.flip(run("grant", "--cancel", "--receipt-file", fifo))).toMatchObject(
          invalid,
        );
        yield* fs.chmod(directory, 0o755);
        expect(yield* Effect.flip(run("grant", "insecure-directory"))).toMatchObject({
          detail: "Could not save the withdrawal receipt in the private Hub receipts directory.",
        });
        yield* fs.chmod(directory, 0o700);
      }
      const oversized = path.join(home, "oversized receipt");
      yield* fs.writeFileString(oversized, fileReceipt + " ".repeat(16_384));
      expect(
        yield* Effect.flip(run("grant", "--cancel", "--receipt-file", oversized)),
      ).toMatchObject(invalid);
      expect(
        yield* Effect.flip(run("revoke", "--cancel", "--receipt-file", customPath)),
      ).toBeDefined();
      expect(yield* fs.exists(customPath)).toBe(true);
      yield* run("grant", "--cancel", "--receipt-file", customPath);
      expect((yield* TestConsole.logLines).at(-1)).toBe("Request withdrawn.");
      expect(yield* fs.exists(customPath)).toBe(false);
      expect(yield* fs.exists(storedPath)).toBe(false);

      yield* run("grant", "person-can-withdraw");
      const personPath = yield* defaultReceiptPath;
      const personReceipt = yield* fs.readFileString(personPath);
      const personRequest = personReceipt.split(".")[0]!;
      const output = [...(yield* TestConsole.logLines), ...(yield* TestConsole.errorLines)].join(
        "\n",
      );
      for (const secret of [receipt, fileReceipt, personReceipt]) {
        expect(output.includes(secret.trim())).toBe(false);
      }
      const config = yield* resolveCliAuthConfig({ baseDir: Option.some(home) }, Option.none(), {
        quietLogs: true,
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      const [person, unconfirmed] = yield* Effect.gen(function* () {
        const sessions = yield* SessionStore;
        const issue = (subject: string) =>
          sessions.issue({
            subject,
            scopes: [AuthAccessReadScope, AuthAccessWriteScope],
            client: { deviceType: "desktop" },
          });
        return [yield* issue("desktop-bootstrap"), yield* issue("one-time-token")] as const;
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config))),
        ),
      );
      const cancelAs = (token: string) =>
        run("grant", "--cancel", "--request-id", personRequest, "--person-token-stdin").pipe(
          withStdin(token),
        );
      expect(yield* Effect.flip(cancelAs(unconfirmed.token))).toBeDefined();
      yield* cancelAs(person.token);
      expect((yield* TestConsole.logLines).at(-1)).toBe("Request withdrawn.");
      expect(yield* fs.exists(personPath)).toBe(false);
      yield* run("grant", orchestrator);
      yield* run("grant", orchestrator);
      // The command only asks: it says so, and no grant exists.
      expect((yield* TestConsole.logLines).slice(listed0).join("\n")).toContain(
        "Waiting for confirmation in the app",
      );
      yield* run("list");
      expect(yield* TestConsole.logLines).toContain("No cross-workspace grants.");
      yield* answerAll("decline");
      yield* run("list");
      expect(yield* TestConsole.logLines).not.toContain(orchestrator);
      yield* run("grant", orchestrator);
      yield* answerAll("confirm");
      yield* run("list");
      expect(yield* TestConsole.logLines).toContain(orchestrator);
      // A revoke racing grants of other threads stays revoked once a person has confirmed them all.
      const others = ["b1", "b2", "b3", "b4", "b5"];
      yield* Effect.all([run("revoke", orchestrator), ...others.map((id) => run("grant", id))], {
        concurrency: "unbounded",
      });
      const unchanged = (yield* TestConsole.logLines).length;
      yield* run("list");
      expect((yield* TestConsole.logLines).slice(unchanged)).toEqual([
        "No cross-workspace grants.",
      ]);
      yield* answerAll("confirm");
      const before = (yield* TestConsole.logLines).length;
      yield* run("list");
      expect((yield* TestConsole.logLines).slice(before)).toEqual(others);
      // A policy on for one thread alone lists that thread's grant, as Settings would.
      const single = (yield* TestConsole.logLines).length;
      yield* run("list").pipe(
        Effect.provideService(WorkspacePolicySource, ({ threadId, anyWorkspace }) => ({
          crossWorkspaceGrants: anyWorkspace === true || threadId === "b2",
        })),
      );
      expect((yield* TestConsole.logLines).slice(single)).toEqual(["b2"]);
      expect((yield* Effect.flip(run("grant", " ")))._tag).toBe("CrossWorkspaceError");
      // A linked thread is granted through a link session a pairing issued here, named with --link;
      // the environment it claimed is the peer's own word and only narrows the list.
      const files = yield* fs.readDirectory(home, { recursive: true });
      const database = files.find((file) => file.endsWith("statev2.sqlite"));
      expect(database).toBeDefined();
      const seeded = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const link = (id: string, label: string, environment: string) =>
          Effect.gen(function* () {
            yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
            issued_at, expires_at) VALUES (${id}, 'mcp-client', '', 'bearer-access-token', ${label},
            '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
            yield* bindPeerLinkEnvironment(id, {
              peerLink: true,
              redirectUri: `http://127.0.0.1/t3code-peer-link?environment=${environment}`,
            });
          });
        yield* link("link-laptop", "T3 Code · Laptop", "laptop");
        yield* link("link-desk-1", "T3 Code · Desk", "desk");
        yield* link("link-desk-2", "T3 Code · Desk again", "desk");
        // A pairing handshake whose peer claimed no environment (an older Hub): still a link session.
        yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
        issued_at, expires_at) VALUES ('link-old', 'mcp-client', '', 'bearer-access-token',
        'T3 Code · Old', '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
        yield* bindPeerLinkEnvironment("link-old", {
          peerLink: true,
          redirectUri: "http://127.0.0.1/t3code-peer-link",
        });
        // Sessions only named like links, whatever the name or when: no handshake recorded them.
        for (const [id, label] of [
          ["link-named", "T3 Code · Named"],
          ["link-earlier", "Banneret Hub · Earlier PC"],
        ] as const)
          yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, client_label,
          issued_at, expires_at) VALUES (${id}, 'mcp-client', '', 'bearer-access-token', ${label},
          '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
        // This machine's own link to another environment: a call out, never a session here.
        yield* sql`INSERT INTO peer_environment_links (environment_id, secret_name, label, urls_json,
        access, linked_at, expires_at, fenced) VALUES ('workstation', 'secret', 'Workstation',
        '[]', 'full-access', '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z', 1)`;
      });
      yield* seeded.pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: `${home}/${database}` })),
        Effect.scoped,
      );
      // --from never picks a link: the environment is the peer's own claim.
      const fromOnly = yield* Effect.exit(run("grant", "--from", "laptop", "remote-orchestrator"));
      const exitCodes: Array<number> = [];
      Runtime.defaultTeardown(fromOnly, (code) => exitCodes.push(code));
      expect(exitCodes).toEqual([1]);
      const refused = yield* Effect.flip(run("grant", "--from", "laptop", "remote-orchestrator"));
      expect(refused.message).toContain("--from does not pick a link");
      expect(refused.message).toContain("--link <session id>");
      // The error names no session or environment but the one typed.
      for (const other of ["link-laptop", "link-desk", "link-old", "workstation", "Workstation"])
        expect(refused.message).not.toContain(other);
      yield* run("grant", "--link", "link-laptop", "remote-orchestrator");
      yield* answerAll("confirm");
      const listed = (yield* TestConsole.logLines).length;
      yield* run("list");
      const lines = (yield* TestConsole.logLines).slice(listed);
      expect(lines.slice(0, others.length + 1)).toEqual([
        ...others,
        "remote-orchestrator  link link-laptop  T3 Code · Laptop  claims environment laptop (the peer's own claim, not verified)",
      ]);
      // --from narrows the list, with the claim labelled and when each session was paired.
      const narrowed = (yield* TestConsole.logLines).length;
      yield* run("list", "--from", "desk");
      const desk = (yield* TestConsole.logLines).slice(narrowed).join("\n");
      expect(desk).toContain(
        "Incoming links that claim desk. The claim is the peer's own and is not verified",
      );
      expect(desk).toMatch(
        /link-desk-1  T3 Code · Desk  claims environment desk \(the peer's own claim, not verified\)  paired \d{4}-/,
      );
      expect(desk).toContain("link-desk-2");
      expect(desk.split("Incoming links that claim desk")[1]).not.toContain("link-laptop");
      expect(desk).not.toContain("Outgoing links");
      yield* run("grant", "--from", "desk", "--link", "link-desk-2", "remote-orchestrator");
      yield* answerAll("confirm");
      const mismatched = yield* Effect.flip(
        run("grant", "--from", "laptop", "--link", "link-desk-1", "remote-orchestrator"),
      );
      expect(mismatched.message).toContain("does not claim laptop");
      for (const other of ["link-laptop", "link-desk-2", "link-old"])
        expect(mismatched.message).not.toContain(other);
      // A session only named like a link is neither listed nor grantable.
      for (const named of ["link-named", "link-earlier"]) {
        const unrecorded = yield* Effect.flip(run("grant", "--link", named, "remote-orchestrator"));
        expect(unrecorded.message).toContain(`No live link session ${named} here`);
      }
      const all = (yield* TestConsole.logLines).length;
      yield* run("list");
      const text0 = (yield* TestConsole.logLines).slice(all).join("\n");
      expect(text0).not.toContain("link-named");
      expect(text0).not.toContain("Banneret Hub · Earlier PC");
      expect(text0).toContain("link-old  T3 Code · Old  claims no environment");
      // This machine's own link to an environment is not a session here, and a grant cannot go on it.
      const outgoing = yield* Effect.flip(
        run("grant", "--link", "workstation", "remote-orchestrator"),
      );
      expect(outgoing.message).toContain("one of this machine's own outgoing links");
      expect(outgoing.message).not.toContain("Workstation");
      yield* run("grant", "--link", "link-old", "remote-orchestrator");
      yield* answerAll("confirm");
      yield* run("revoke", "--link", "link-old", "remote-orchestrator");
      yield* answerAll("confirm");
      expect(
        (yield* Effect.flip(run("revoke", "--from", "laptop", "remote-orchestrator"))).message,
      ).toContain("--from does not pick a link");
      yield* run("revoke", "--link", "link-laptop", "remote-orchestrator");
      yield* run("revoke", "--link", "link-desk-2", "remote-orchestrator");
      yield* answerAll("confirm");
      const revoked = (yield* TestConsole.logLines).length;
      yield* run("list");
      const after = (yield* TestConsole.logLines).slice(revoked);
      expect(after.slice(0, others.length)).toEqual(others);
      expect(after.join("\n")).not.toContain("remote-orchestrator");
      expect(after.join("\n")).toContain(
        "link-desk-1  T3 Code · Desk  claims environment desk (the peer's own claim, not verified)",
      );
      // The list says which way each link goes. A grant named after an outgoing link grants nothing.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO banneret_cross_workspace_link_grants (link_id, thread_id, title)
        VALUES ('workstation', 'remote-orchestrator', 'Old grant')`;
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: `${home}/${database}` })),
        Effect.scoped,
      );
      const marked = (yield* TestConsole.logLines).length;
      yield* run("list");
      const text = (yield* TestConsole.logLines).slice(marked).join("\n");
      expect(text).not.toContain("Old grant");
      expect(text).toContain("Incoming links: sessions a pairing here issued");
      expect(text).toContain("Outgoing links: this machine's links to other environments");
      expect(text).toContain("workstation  Workstation");
      // A revoke on an ended link asks nobody, and touches only that link.
      const stored = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
        effect.pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: `${home}/${database}` })),
          Effect.scoped,
        );
      // The rows themselves: the ones seeded here carry no signature, so no list shows them.
      const grantedLinks = stored(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly link_id: string }>`SELECT link_id
            FROM banneret_cross_workspace_link_grants ORDER BY link_id`,
        ),
      ).pipe(Effect.map((rows) => rows.map((row) => row.link_id)));
      const revoke = (linkId: string) => run("revoke", "--link", linkId, "remote-orchestrator");
      yield* run("grant", "--link", "link-desk-1", "remote-orchestrator");
      const pendingReceipt = yield* defaultReceiptPath;
      expect(yield* fs.exists(pendingReceipt)).toBe(true);
      yield* stored(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const now = yield* DateTime.now;
          const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
          for (const id of ["link-desk-1", "link-desk-2", "link-old"])
            yield* sql`INSERT INTO banneret_cross_workspace_link_grants (link_id, thread_id)
              VALUES (${id}, 'remote-orchestrator')`;
          yield* sql`UPDATE auth_sessions SET revoked_at = issued_at WHERE session_id = 'link-desk-1'`;
          yield* sql`UPDATE auth_sessions SET expires_at = ${daysAgo(1)} WHERE session_id = 'link-desk-2'`;
          yield* sql`UPDATE auth_sessions SET expires_at = ${daysAgo(8)} WHERE session_id = 'link-old'`;
        }),
      );
      const everyGrant = ["link-desk-1", "link-desk-2", "link-old", "workstation"];
      // A typo, or an outgoing link's id, was never a link session here.
      for (const unknown of ["link-typo", "workstation"])
        expect((yield* Effect.flip(revoke(unknown))).message).toContain(`No such link ${unknown}`);
      expect(yield* grantedLinks).toEqual(everyGrant);
      yield* revoke("link-desk-2");
      expect((yield* TestConsole.logLines).at(-1)).toContain("Link link-desk-2 has expired");
      expect(yield* grantedLinks).toEqual(everyGrant);
      yield* revoke("link-desk-1");
      expect((yield* TestConsole.logLines).at(-1)).toBe(
        "Removed the grant for remote-orchestrator through link link-desk-1, which has ended.",
      );
      expect(yield* grantedLinks).toEqual(["link-desk-2", "link-old", "workstation"]);
      expect(yield* fs.exists(pendingReceipt)).toBe(false);
      expect((yield* Effect.flip(revoke("link-desk-1"))).message).toContain(
        "has no grant through link",
      );
      yield* revoke("link-old");
      expect(yield* grantedLinks).toEqual(["link-desk-2", "workstation"]);
      expect((yield* Effect.flip(run("grant", "--from", " ", "x")))._tag).toBe(
        "CrossWorkspaceError",
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          NetService.layer,
          TestConsole.layer,
          testAuthority,
        ),
      ),
      Effect.scoped,
      withCompanyPolicy,
    ),
);

// What a person is asked, and how an answer changes a grant (personRequests.ts).
const noCheck = () => Effect.undefined;
/** What the app shows and sends back for a request. */
const shownOf = (row: {
  action: "grant" | "revoke";
  threadId: ThreadId;
  linkId: string | null;
}) => ({
  action: row.action,
  threadId: row.threadId,
  linkId: row.linkId,
});
const grantShown = shownOf({ action: "grant", threadId: orchestrator, linkId: null });
const revokeShown = shownOf({ action: "revoke", threadId: orchestrator, linkId: null });
const withRequests = Effect.gen(function* () {
  const requests = yield* personRequests;
  yield* requests.ready;
  const ask = (...args: Parameters<typeof requests.askFromCli>) =>
    requests.askFromCli(...args).pipe(Effect.map(({ id }) => id));
  return { requests: { ...requests, ask }, grants: yield* crossWorkspaceGrants };
});

it.effect("only the creator's receipt or a verified person can withdraw a pending request", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const first = yield* requests.askFromCli("grant", orchestrator);
    const duplicate = yield* requests.askFromCli("grant", orchestrator);
    const other = yield* requests.askFromCli("grant", companyThread);
    yield* grants.grant(orchestrator, undefined, seededGrant(orchestrator));
    const revoked = yield* requests.askFromCli("revoke", orchestrator);
    expect(duplicate).toEqual({ id: first.id, receipt: null });
    expect(
      yield* requests.withdraw("grant", `${first.id}.${other.receipt!.split(".")[1]}`, false),
    ).toBe(false);
    expect(yield* requests.withdraw("revoke", first.receipt!, false)).toBe(false);
    expect(yield* requests.withdraw("grant", first.id, false)).toBe(false);
    expect(yield* requests.withdraw("grant", first.id, true)).toBe(true);
    expect(yield* requests.withdraw("grant", first.receipt!, false)).toBe(false);
    expect(yield* requests.decide(first.id, "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "withdrawn",
      applied: false,
    });
    yield* TestClock.adjust("24 hours");
    expect(yield* requests.withdraw("revoke", revoked.id, true)).toBe(false);
    expect(yield* requests.state(revoked.id)).toBe("pending");
    expect(yield* grants.list).toEqual([]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("a CLI's ask records a pending request, changes no grant, and asking twice is one", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const first = yield* requests.ask("grant", orchestrator);
    expect(yield* requests.ask("grant", orchestrator)).toBe(first);
    expect((yield* requests.pending()).map((open) => [open.action, open.threadId])).toEqual([
      ["grant", orchestrator],
    ]);
    const absent = yield* requests.askFromCli("revoke", orchestrator);
    expect(absent.revocation).toBe("absent");
    expect(yield* requests.state(absent.id)).toBeUndefined();
    expect(yield* grants.list).toEqual([]);
    expect(yield* requests.state(first)).toBe("pending");
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("a confirmation applies the request once, a decline applies nothing", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const grant = yield* requests.ask("grant", orchestrator);
    expect(yield* requests.decide(grant, "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: true,
    });
    expect(yield* grants.list).toEqual([orchestrator]);
    // Deciding again answers with the state it is in, and applies nothing.
    expect(yield* requests.decide(grant, "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: false,
    });
    expect(yield* requests.decide(grant, "decline", grantShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: false,
    });
    const revoke = yield* requests.ask("revoke", orchestrator);
    expect(yield* grants.list).toEqual([]);
    expect(
      yield* requests.decide(revoke, "decline", revokeShown, noCheck, testProof),
    ).toMatchObject({
      state: "pending",
      applied: false,
    });
    expect(yield* requests.decide(revoke, "restore", revokeShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: true,
    });
    expect(yield* grants.list).toEqual([orchestrator]);
    const secondRevoke = yield* requests.ask("revoke", orchestrator);
    expect(yield* grants.list).toEqual([]);
    yield* requests.decide(secondRevoke, "confirm", revokeShown, noCheck, testProof);
    expect(yield* requests.pending()).toEqual([]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("a request expires after 24 hours and then applies nothing", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const id = yield* requests.ask("grant", orchestrator);
    yield* TestClock.adjust("23 hours");
    expect(yield* requests.state(id)).toBe("pending");
    yield* TestClock.adjust("1 hour");
    expect(yield* requests.state(id)).toBe("expired");
    expect(yield* requests.pending()).toEqual([]);
    expect(yield* requests.decide(id, "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "expired",
      applied: false,
    });
    expect(yield* grants.list).toEqual([]);
    // The change can be asked for again; the new request is a new one.
    const again = yield* requests.ask("grant", orchestrator);
    expect(again).not.toBe(id);
    expect(yield* requests.state(again)).toBe("pending");
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("two confirmations at once apply the request once", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const id = yield* requests.ask("grant", orchestrator);
    const answers = yield* Effect.forEach(
      [1, 2, 3],
      () => requests.decide(id, "confirm", grantShown, noCheck, testProof),
      { concurrency: "unbounded" },
    );
    expect(answers.filter((answer) => answer?.applied).length).toBe(1);
    expect(answers.every((answer) => answer?.state === "confirmed")).toBe(true);
    expect(yield* grants.list).toEqual([orchestrator]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("a row written as confirmed grants nothing: only a decision applies", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO banneret_person_requests
      (id, action, thread_id, link_id, state, created_at, expires_at)
      VALUES ('forged', 'grant', ${orchestrator}, NULL, 'confirmed', 0, 9999999999999)`;
    expect(yield* grants.list).toEqual([]);
    expect(yield* requests.pending()).toEqual([]);
    expect(yield* requests.decide("forged", "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: false,
    });
    expect(yield* grants.list).toEqual([]);
    // A thread's reach does not follow the row either.
    const reach = yield* setup();
    expect(yield* reach(orchestratorCaller)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("a confirmation the server cannot apply stays pending, and can be declined", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const id = yield* requests.ask("grant", orchestrator);
    expect(
      yield* requests.decide(id, "confirm", grantShown, () => Effect.succeed("Gone.")),
    ).toEqual({
      state: "pending",
      applied: false,
      refusal: "Gone.",
    });
    expect(yield* grants.list).toEqual([]);
    expect(yield* requests.state(id)).toBe("pending");
    expect(yield* requests.decide(id, "decline", grantShown, noCheck, testProof)).toEqual({
      state: "declined",
      applied: false,
    });
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("only a person answers in the app, and others learn that a request waits, not what", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const mocks = yield* Layer.build(threadMocks);
    const id = yield* requests.ask("grant", orchestrator);
    yield* seedLink("peer", "T3 Code · Laptop", laptop);
    const linked = yield* requests.ask("grant", remoteOrchestrator, "peer");
    const agent = yield* crossWorkspaceRpcHandlers(Effect.succeed(false)).pipe(
      Effect.provide(mocks),
    );
    const refused = yield* Effect.flip(
      agent[CROSS_WORKSPACE_WS_METHODS.act]({
        kind: "decide",
        id,
        decision: "confirm",
        ...grantShown,
        proof: testProof,
      }),
    );
    expect(refused.message).toMatch(/Only a person/);
    expect(yield* grants.list).toEqual([]);
    const seen = yield* agent[CROSS_WORKSPACE_WS_METHODS.list]();
    expect(seen.requests).toEqual([]);
    expect(seen.waiting).toBe(2);
    const person = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
      Effect.provide(mocks),
    );
    const listed = yield* person[CROSS_WORKSPACE_WS_METHODS.list]();
    // What each shows comes from what the server holds of the ids, never from the CLI.
    expect(listed.requests).toEqual([
      expect.objectContaining({
        id,
        action: "grant",
        threadId: orchestrator,
        linkId: null,
        createdAt: "1970-01-01T00:00:00.000Z",
        expiresAt: "1970-01-02T00:00:00.000Z",
      }),
      expect.objectContaining({
        id: linked,
        threadId: remoteOrchestrator,
        linkId: "peer",
        linkLabel: "T3 Code · Laptop",
        environmentId: laptop,
        threadTitle: null,
      }),
    ]);
    expect(
      yield* person[CROSS_WORKSPACE_WS_METHODS.act]({
        kind: "decide",
        id,
        decision: "confirm",
        ...grantShown,
        proof: testProof,
      }),
    ).toEqual({ state: "confirmed" });
    expect(yield* grants.list).toEqual([orchestrator]);
    expect(
      yield* person[CROSS_WORKSPACE_WS_METHODS.act]({
        kind: "decide",
        id: linked,
        decision: "decline",
        action: "grant",
        threadId: remoteOrchestrator,
        linkId: "peer",
      }),
    ).toEqual({ state: "declined" });
    expect(yield* grants.listLinks).toEqual([]);
    expect((yield* person[CROSS_WORKSPACE_WS_METHODS.list]()).waiting).toBe(0);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("holds a confirmation back when the thread is gone or the link has ended", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const mocks = yield* Layer.build(threadMocks);
    const missing = ThreadId.make("not-a-thread");
    const lost = yield* requests.ask("grant", missing);
    const ended = yield* requests.ask("grant", remoteOrchestrator, "no-such-link");
    yield* seedLink("unverified-title", "Active link", laptop);
    const unnamed = yield* requests.ask("grant", remoteOrchestrator, "unverified-title");
    const person = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
      Effect.provide(mocks),
    );
    for (const [id, threadId, linkId] of [
      [lost, missing, null],
      [ended, remoteOrchestrator, "no-such-link"],
      [unnamed, remoteOrchestrator, "unverified-title"],
    ] as const) {
      const answer = yield* person[CROSS_WORKSPACE_WS_METHODS.act]({
        kind: "decide",
        id,
        decision: "confirm",
        action: "grant",
        threadId,
        linkId,
      });
      expect(answer).toMatchObject({ state: "pending", refusal: expect.any(String) });
    }
    expect(yield* grants.list).toEqual([]);
    expect(yield* grants.listLinks).toEqual([]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("shows a session that is not a person no grant, link, environment or title", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const mocks = yield* Layer.build(threadMocks);
    yield* seedLink("peer", "T3 Code · Laptop", laptop);
    yield* grants.grant(remoteOrchestrator, "peer", seededGrant(remoteOrchestrator, "peer"));
    yield* requests.ask("grant", orchestrator);
    const agent = yield* crossWorkspaceRpcHandlers(Effect.succeed(false)).pipe(
      Effect.provide(mocks),
    );
    const seen = yield* agent[CROSS_WORKSPACE_WS_METHODS.list]();
    expect(seen).toEqual({
      grantsEnabled: true,
      person: false,
      grants: [],
      requests: [],
      incoming: [],
      waiting: 1,
    });
    expect(JSON.stringify(seen)).not.toMatch(/Laptop|laptop|remote-orchestrator|peer/);
    const person = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
      Effect.provide(mocks),
    );
    const shown = yield* person[CROSS_WORKSPACE_WS_METHODS.list]();
    expect(shown.person).toBe(true);
    expect(shown.grants.map((grant) => [grant.linkLabel, grant.environmentId])).toEqual([
      ["T3 Code · Laptop", laptop],
    ]);
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect(
  "fails closed: no live thread, no thread service, or a failed lookup is no confirmation",
  () =>
    Effect.gen(function* () {
      const { requests, grants } = yield* withRequests;
      const confirm = (handlers: Effect.Success<ReturnType<typeof crossWorkspaceRpcHandlers>>) =>
        Effect.gen(function* () {
          const id = yield* requests.ask("grant", orchestrator);
          return yield* handlers[CROSS_WORKSPACE_WS_METHODS.act]({
            kind: "decide",
            id,
            decision: "confirm",
            ...grantShown,
            proof: testProof,
          });
        });
      // No thread service at all: the thread cannot be seen to exist.
      const unserved = yield* crossWorkspaceRpcHandlers(Effect.succeed(true));
      expect(yield* confirm(unserved)).toMatchObject({
        state: "pending",
        refusal: expect.any(String),
      });
      // A lookup that fails.
      const failing = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService)({
            getThreadShell: () => Effect.fail(new Error("database is locked") as never),
          }),
        ),
      );
      expect(yield* confirm(failing)).toMatchObject({
        state: "pending",
        refusal: expect.any(String),
      });
      // A thread that was deleted.
      const deleted = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                ...liveThreadShell(id),
                deletedAt: "2026-01-01T00:00:00Z",
              } as never),
          }),
        ),
      );
      expect(yield* confirm(deleted)).toMatchObject({
        state: "pending",
        refusal: expect.any(String),
      });
      expect(yield* grants.list).toEqual([]);
      // A live thread is the one that confirms.
      const mocks = yield* Layer.build(threadMocks);
      const live = yield* crossWorkspaceRpcHandlers(Effect.succeed(true)).pipe(
        Effect.provide(mocks),
      );
      expect(yield* confirm(live)).toEqual({ state: "confirmed" });
      expect(yield* grants.list).toEqual([orchestrator]);
    }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("answers only the request the person was shown", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const id = yield* requests.ask("grant", orchestrator);
    const mismatches = [
      { ...grantShown, action: "revoke" as const },
      { ...grantShown, threadId: remoteOrchestrator },
      { ...grantShown, linkId: "peer" },
    ];
    for (const shown of mismatches)
      for (const decision of ["confirm", "decline"] as const)
        expect(yield* requests.decide(id, decision, shown, noCheck, testProof)).toMatchObject({
          state: "pending",
          applied: false,
          refusal: expect.stringContaining("not the one you were shown"),
        });
    expect(yield* grants.list).toEqual([]);
    expect(yield* requests.state(id)).toBe("pending");
    // A request for a link is shown with its link id, and only that link's id answers it.
    const linked = yield* requests.ask("grant", remoteOrchestrator, "peer");
    const shown = shownOf({ action: "grant", threadId: remoteOrchestrator, linkId: "peer" });
    expect(
      yield* requests.decide(linked, "confirm", { ...shown, linkId: "other" }, noCheck, testProof),
    ).toMatchObject({
      state: "pending",
    });
    expect(yield* requests.decide(linked, "confirm", shown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: true,
    });
    expect(yield* requests.decide(id, "confirm", grantShown, noCheck, testProof)).toEqual({
      state: "confirmed",
      applied: true,
    });
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("reads the expiry at the update itself, after a slow check", () =>
  Effect.gen(function* () {
    const { requests, grants } = yield* withRequests;
    const id = yield* requests.ask("grant", orchestrator);
    yield* TestClock.adjust("1439 minutes");
    // Still open when the decision starts, and over by the time the check is done.
    const slow = () => Effect.as(TestClock.adjust("2 minutes"), undefined);
    expect(yield* requests.decide(id, "confirm", grantShown, slow, testProof)).toEqual({
      state: "expired",
      applied: false,
    });
    expect(yield* grants.list).toEqual([]);
    expect(yield* requests.state(id)).toBe("expired");
  }).pipe(Effect.provide(testLayer), Effect.scoped, withCompanyPolicy),
);

it.effect("local agents can reach other local workspaces without a grant store", () =>
  Effect.gen(function* () {
    const reach = yield* setup();
    expect(yield* reach(orchestratorCaller)).toEqual(all);
    expect(yield* reach(outsideAgent)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

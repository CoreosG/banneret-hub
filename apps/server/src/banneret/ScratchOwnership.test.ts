import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import {
  AuthEnvironmentMaintainScope,
  BANNERET_WORKSPACES_WS_METHODS,
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadLaunchInput,
  type ScratchOwnersRepairInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { PeerSenderKeys } from "./peerSenderIdentity.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendResult,
} from "../orchestration-v2/ThreadManagementService.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { makeAgentWorkspaceThreads } from "./agentWorkspaceThreads.ts";
import { seededGrant, testAuthority } from "./grantAuthority.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import {
  authorizeScratchLaunch,
  flaggedScratch,
  makeScratchCommandOwnership,
  makeScratchCreation,
} from "./scratchCreation.ts";
import {
  dropPhantomUnassigned,
  readScratchOwners,
  readScratchWorkspaceId,
  moveScratchOwner,
  recordScratchOwner,
  reserveUnassigned,
  scratchOwnershipRpcHandlers,
  settleReservation,
} from "./ScratchOwnership.ts";
import { saveDesignations } from "./OrchestratorState.ts";
import { makeWorkspaceThreadListFilter } from "./workspaceThreadListFilter.ts";
import { put, workspacesFilePath } from "./Workspaces.ts";

const company = {
  id: "company",
  name: "Company",
  kind: "solo" as const,
  projectKeys: [],
  updatedAt: "2026-01-01T00:00:00Z",
};
const personalThread = ThreadId.make("personal");
const companyThread = ThreadId.make("company");
const scratch = ProjectId.make("scratch");
const environmentId = EnvironmentId.make("local");

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "scratch-ownership-" }).pipe(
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

const writeOwnersFile = (contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(yield* workspacesFilePath);
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "scratch-owners.json"), contents);
    return path.join(dir, "scratch-owners.json");
  });

it.effect(
  "an empty ownership file is Default for every No project thread, like a missing one",
  () =>
    Effect.gen(function* () {
      yield* writeOwnersFile("");
      expect(yield* readScratchOwners).toEqual({});
      yield* recordScratchOwner(companyThread, company.id);
      expect(yield* readScratchOwners).toEqual({ [companyThread]: company.id });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "tells clients an unreadable ownership file is unreadable instead of ending the stream",
  () =>
    Effect.gen(function* () {
      yield* writeOwnersFile("{broken");
      const first = yield* Stream.runHead(
        scratchOwnershipRpcHandlers(Effect.succeed(true))[
          BANNERET_WORKSPACES_WS_METHODS.scratchOwners
        ](),
      );
      expect(first).toEqual(Option.some({ unreadable: true }));
    }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps scratch ownership unknown until its unreadable file is repaired", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* writeOwnersFile("{broken");
    yield* Effect.flip(readScratchOwners);
    yield* Effect.flip(recordScratchOwner(companyThread, company.id));
    expect(yield* fs.readFileString(file)).toBe("{broken");
    yield* writeOwnersFile(JSON.stringify({ [companyThread]: company.id }));
    expect(yield* readScratchOwners).toEqual({ [companyThread]: company.id });
  }).pipe(Effect.provide(testLayer)),
);

const lostThread = ThreadId.make("lost");
const listing = Effect.succeed({
  threads: [personalThread, companyThread, lostThread].map((threadId) => ({
    threadId,
    title: `Title of ${threadId}`,
  })),
  targets: [
    { id: "personal", name: "Default" },
    { id: company.id, name: company.name },
  ],
});
const repairMethod = BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair;
const repair = (input: ScratchOwnersRepairInput, person = true) =>
  scratchOwnershipRpcHandlers(Effect.succeed(person), listing)[repairMethod](input);
const unassignedIds = (result: { unassigned: ReadonlyArray<{ threadId: string }> }) =>
  result.unassigned.map((thread) => thread.threadId).sort();

it.effect("repairs an unreadable ownership file only once a person confirms the preview", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* put({ workspaces: [company] });
    // One entry names a known workspace; one is not a string; `lost` is in no file at all.
    const broken = JSON.stringify({ [companyThread]: company.id, [personalThread]: 42 });
    const file = yield* writeOwnersFile(broken);
    const beside = Effect.map(fs.readDirectory(path.dirname(file)), (names) =>
      names.filter((name) => name.startsWith("scratch-owners.json.")),
    );
    expect(yield* Effect.flip(repair({}, false))).toHaveProperty(
      "_tag",
      "ScratchOwnersRepairError",
    );

    const preview = yield* repair({});
    expect(preview).toMatchObject({ state: "preview", kept: 1, dropped: 1, seeded: 0 });
    expect(unassignedIds(preview)).toEqual([lostThread, personalThread].sort());
    expect(preview.unassigned.find((thread) => thread.threadId === lostThread)?.title).toBe(
      "Title of lost",
    );
    expect(preview.targets.map((target) => target.id)).toEqual(["personal", company.id]);
    expect(yield* fs.readFileString(file)).toBe(broken);
    expect(yield* beside).toEqual([]);
    expect(yield* Effect.flip(repair({ confirm: "another file" }))).toHaveProperty(
      "message",
      "The file changed since the preview. Review the repair again.",
    );
    expect(yield* beside).toEqual([]);

    const seen = yield* Deferred.make<void>();
    const handlers = scratchOwnershipRpcHandlers(Effect.succeed(true), listing);
    const changes = yield* handlers[BANNERET_WORKSPACES_WS_METHODS.scratchOwners]().pipe(
      Stream.tap(() => Deferred.succeed(seen, undefined)),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Deferred.await(seen);
    // No choice for the lost threads: nothing puts them in Default.
    const repaired = yield* repair({ confirm: preview.fingerprint });
    expect(repaired.state).toBe("repaired");
    expect(unassignedIds(repaired)).toEqual([lostThread, personalThread].sort());
    const written = {
      [companyThread]: company.id,
      [personalThread]: "unassigned",
      [lostThread]: "unassigned",
    };
    expect(yield* Fiber.join(changes)).toEqual([{ unreadable: true }, written]);
    expect(yield* beside).toEqual([path.basename(repaired.backup!)]);
    expect(yield* fs.readFileString(repaired.backup!)).toBe(broken);
    if ((yield* HostProcess.Platform) !== "win32")
      expect((yield* fs.stat(repaired.backup!)).mode & 0o777).toBe(0o600);
    expect(yield* readScratchOwners).toEqual(written);
    expect(yield* readScratchWorkspaceId(companyThread)).toBe(company.id);
    for (const hidden of [personalThread, lostThread])
      expect(yield* Effect.flip(readScratchWorkspaceId(hidden))).toHaveProperty(
        "_tag",
        "ScratchOwnerUnassigned",
      );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reads nothing from a file that is not JSON and lists every thread as unassigned", () =>
  Effect.gen(function* () {
    yield* put({ workspaces: [company] });
    yield* writeOwnersFile(`{"${companyThread}": "${company.id}", "x`);
    const preview = yield* repair({});
    expect(preview).toMatchObject({ state: "preview", kept: 0, dropped: null });
    expect(unassignedIds(preview)).toEqual([companyThread, lostThread, personalThread].sort());
  }).pipe(Effect.provide(testLayer)),
);

it.effect("recovers an owner from a main orchestrator designation, never from absence", () =>
  Effect.gen(function* () {
    yield* put({ workspaces: [company] });
    yield* saveDesignations(company.id, { main: companyThread, projects: {} });
    yield* writeOwnersFile("{broken");
    const preview = yield* repair({});
    expect(preview).toMatchObject({ state: "preview", kept: 0, seeded: 1 });
    expect(unassignedIds(preview)).toEqual([lostThread, personalThread].sort());
    yield* repair({ confirm: preview.fingerprint });
    expect(yield* readScratchOwners).toMatchObject({ [companyThread]: company.id });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("assigns unassigned threads only to a listed target, and only a person's choice", () =>
  Effect.gen(function* () {
    yield* put({ workspaces: [company] });
    const file = yield* writeOwnersFile("{broken");
    const first = yield* repair({});
    yield* repair({ confirm: first.fingerprint });
    const open = yield* repair({});
    expect(open.state).toBe("preview");
    expect(unassignedIds(open)).toEqual([companyThread, lostThread, personalThread].sort());
    const choose = (assign: Record<string, string>, person = true) =>
      repair({ confirm: open.fingerprint, assign: assign as never }, person);
    for (const bad of [
      { [lostThread]: "no-such-workspace" },
      { [lostThread]: "unassigned" },
      { elsewhere: "personal" },
    ])
      expect(yield* Effect.flip(choose(bad))).toHaveProperty(
        "message",
        "That choice is not available. Review the repair again.",
      );
    expect(yield* Effect.flip(choose({ [lostThread]: "personal" }, false))).toHaveProperty(
      "_tag",
      "ScratchOwnersRepairError",
    );
    expect(yield* readScratchOwners).toMatchObject({ [lostThread]: "unassigned" });

    const done = yield* choose({ [lostThread]: "personal", [companyThread]: company.id });
    expect(done.state).toBe("repaired");
    expect(unassignedIds(done)).toEqual([personalThread]);
    expect(yield* readScratchWorkspaceId(lostThread)).toBeNull();
    expect(yield* readScratchWorkspaceId(companyThread)).toBe(company.id);
    expect((yield* readScratchOwners)[personalThread]).toBe("unassigned");
    const last = yield* repair({});
    yield* repair({ confirm: last.fingerprint, assign: { [personalThread]: "personal" } as never });
    expect(yield* repair({})).toMatchObject({ state: "readable" });
    expect(yield* FileSystem.FileSystem.pipe(Effect.flatMap((fs) => fs.exists(file)))).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("writes the file through a temp name of its own", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* writeOwnersFile("{}");
    // The name an earlier build used for every write: a writer that still used it would fail here.
    yield* fs.makeDirectory(`${file}.new`);
    yield* recordScratchOwner(companyThread, company.id);
    yield* recordScratchOwner(personalThread, company.id);
    expect(JSON.parse(yield* fs.readFileString(file))).toEqual({
      [companyThread]: company.id,
      [personalThread]: company.id,
    });
    const left = (yield* fs.readDirectory(path.dirname(file))).filter((name) =>
      name.endsWith(".new"),
    );
    expect(left).toEqual(["scratch-owners.json.new"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([true, false])(
  "hides No project threads with unreadable ownership and workspace grants %s",
  (grantsEnabled) =>
    Effect.gen(function* () {
      yield* writeOwnersFile("{broken");
      yield* put({ workspaces: [company] });
      const personalApp = ProjectId.make("personal-app");
      const caller = ThreadId.make("caller");
      const sibling = ThreadId.make("sibling");
      const shells = new Map([
        [caller, { ...liveThreadShell(caller), projectId: personalApp }],
        [sibling, { ...liveThreadShell(sibling), projectId: personalApp }],
        [companyThread, { ...liveThreadShell(companyThread), projectId: scratch }],
      ]);
      const readShell: ThreadManagementService["Service"]["getThreadShell"] = (id) =>
        Effect.succeed(shells.get(id) ?? null);
      const mocks = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({ getThreadShell: readShell }),
          Layer.mock(OrchestratorV2)({ getThreadShell: readShell }),
        ),
      );
      const [, engine] = yield* makeAgentWorkspaceThreads(
        Context.get(mocks, ThreadManagementService),
        Context.get(mocks, OrchestratorV2),
        {
          listShells: () =>
            Effect.succeed([
              { id: personalApp, workspaceRoot: "/me/app", repositoryIdentity: null } as never,
            ]),
        },
      );
      const agent: McpInvocationContext["Service"] = {
        environmentId,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        requestNamespace: "test",
        thread: { threadId: caller } as NonNullable<McpInvocationContext["Service"]["thread"]>,
        client: undefined,
      };
      yield* Effect.gen(function* () {
        expect(yield* engine.getThreadShell(companyThread)).toBeNull();
        expect(yield* engine.getThreadShell(sibling)).toMatchObject({ id: sibling });
      }).pipe(
        Effect.provideService(McpInvocationContext, agent),
        Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
          grantsEnabled && threadId === caller ? { crossWorkspaceGrants: true } : undefined,
        ),
      );
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("partitions the input to agent counting and pagination by the caller's workspace", () =>
  Effect.gen(function* () {
    yield* put({ workspaces: [company] });
    yield* recordScratchOwner(companyThread, company.id);
    const filter = yield* makeWorkspaceThreadListFilter;
    const projects = { listShells: () => Effect.succeed([]) };
    const personal = { id: personalThread, projectId: scratch };
    const member = { id: companyThread, projectId: scratch };
    expect(yield* filter(projects, environmentId, member, [personal, member])).toEqual([member]);
    expect(yield* filter(projects, environmentId, undefined, [member, personal])).toEqual([
      personal,
    ]);
    expect(yield* filter(projects, environmentId, null, [member, personal])).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([true, false])(
  "scopes direct thread reads and mutations when workspace grants are %s",
  (grantsEnabled) =>
    Effect.gen(function* () {
      yield* put({ workspaces: [company] });
      yield* recordScratchOwner(companyThread, company.id);
      const shell = (id: ThreadId) => ({ ...liveThreadShell(id), projectId: scratch });
      const readShell: ThreadManagementService["Service"]["getThreadShell"] = (id) =>
        Effect.succeed(id === personalThread || id === companyThread ? shell(id) : null);
      const called: ThreadId[] = [];
      const readMessages: ThreadManagementService["Service"]["getMessagesById"] = (id) =>
        Effect.sync(() => {
          called.push(id);
          return new Map();
        });
      const shouldNotRun = () => Effect.die("A hidden thread operation was executed");
      const mocks = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
            getThreadShell: readShell,
            getMessagesById: readMessages,
            getTimelinePage: shouldNotRun,
            waitForThread: shouldNotRun,
            sendToThread: () =>
              Effect.succeed({ delivery: "queued" } as ThreadManagementSendResult),
          }),
          Layer.mock(OrchestratorV2)({ getThreadShell: readShell, getMessagesById: readMessages }),
        ),
      );
      const [threads, engine] = yield* makeAgentWorkspaceThreads(
        Context.get(mocks, ThreadManagementService),
        Context.get(mocks, OrchestratorV2),
        { listShells: () => Effect.succeed([]) },
      );
      const agent: McpInvocationContext["Service"] = {
        environmentId,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        requestNamespace: "test",
        thread: { threadId: personalThread } as NonNullable<
          McpInvocationContext["Service"]["thread"]
        >,
        client: undefined,
      };
      yield* Effect.gen(function* () {
        if (!grantsEnabled) {
          expect(yield* threads.getThreadShell(companyThread)).toEqual(shell(companyThread));
          expect(yield* engine.getThreadShell(companyThread)).toEqual(shell(companyThread));
          yield* engine.getMessagesById(companyThread, []);
          expect(called).toEqual([companyThread]);
          expect(
            (yield* threads.sendToThread({
              threadId: companyThread,
              projectId: scratch,
              commandId: CommandId.make("send"),
              messageId: MessageId.make("hello"),
              text: "Hello",
              attachments: [],
              mode: "auto",
              createdBy: "agent",
              creationSource: "mcp",
            })).delivery,
          ).toBe("queued");
          return;
        }
        const unknown = ThreadId.make("unknown");
        expect(yield* threads.getThreadShell(companyThread)).toBe(
          yield* threads.getThreadShell(unknown),
        );
        expect(yield* engine.getThreadShell(companyThread)).toBeNull();
        yield* engine.getMessagesById(personalThread, []);
        expect(called).toEqual([personalThread]);
        const hidden = { projectId: scratch, threadId: companyThread };
        const missing = { projectId: scratch, threadId: unknown };
        for (const target of [hidden, missing]) {
          expect(
            (yield* Effect.flip(threads.getTimelinePage(target.threadId, { limit: 1 })))._tag,
          ).toBe("OrchestratorProjectionError");
          expect((yield* Effect.flip(engine.getMessagesById(target.threadId, [])))._tag).toBe(
            "OrchestratorProjectionError",
          );
          expect(
            (yield* Effect.flip(threads.waitForThread({ ...target, timeoutMs: 1 })))._tag,
          ).toBe("ThreadManagementThreadNotFoundError");
          expect(
            (yield* Effect.flip(
              threads.sendToThread(target as Parameters<typeof threads.sendToThread>[0]),
            ))._tag,
          ).toBe("ThreadManagementThreadNotFoundError");
        }
        expect(called).toEqual([personalThread]);
      }).pipe(
        Effect.provideService(McpInvocationContext, agent),
        Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
          grantsEnabled && threadId === personalThread ? { crossWorkspaceGrants: true } : undefined,
        ),
      );
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect.each([true, false])(
  "checks a Full-access peer's reach to No project threads with workspace grants %s",
  (grantsEnabled) =>
    Effect.gen(function* () {
      yield* put({ workspaces: [company] });
      yield* recordScratchOwner(companyThread, company.id);
      const shells = [personalThread, companyThread].map((id) => ({
        ...liveThreadShell(id),
        projectId: scratch,
      }));
      const unresolved = liveThreadShell(ThreadId.make("unresolved"));
      const delivered: ThreadId[] = [];
      const mocks = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                id === unresolved.id
                  ? unresolved
                  : (shells.find((shell) => shell.id === id) ?? null),
              ),
            listProjectThreads: () => Effect.succeed(shells),
            sendToThread: ({ threadId }) =>
              Effect.sync(() => {
                delivered.push(threadId);
                return { delivery: "queued" } as ThreadManagementSendResult;
              }),
            waitForThread: ({ threadId }) =>
              Effect.succeed({ threadId, run: null, timedOut: false }),
          }),
          Layer.mock(OrchestratorV2)({}),
        ),
      );
      const [threads] = yield* makeAgentWorkspaceThreads(
        Context.get(mocks, ThreadManagementService),
        Context.get(mocks, OrchestratorV2),
        { listShells: () => Effect.succeed([]) },
      );
      const grants = yield* crossWorkspaceGrants;
      yield* grants.ready;
      const sender = ThreadId.make("remote-orchestrator");
      const credential = Buffer.alloc(32, 4).toString("base64url");
      const digest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)),
      ).pipe(Effect.map((value) => Buffer.from(value).toString("base64url")));
      const cases = [
        { access: "approval-required", granted: false },
        { access: "full-access", granted: false },
        { access: "full-access", granted: true },
        // Below Full access a grant widens nothing.
        { access: "approval-required", granted: true },
      ] as const;
      for (const { access, granted } of cases) {
        if (granted) yield* grants.grant(sender, "peer", seededGrant(sender, "peer"));
        yield* Effect.gen(function* () {
          expect(yield* threads.listProjectThreads({ includeSubagents: false })).toEqual([]);
          expect(yield* threads.getThreadShell(unresolved.id)).toBeNull();
          for (const shell of shells) {
            const target = { threadId: shell.id, projectId: scratch };
            const send = threads.sendToThread({
              ...target,
              commandId: CommandId.make("send"),
              messageId: MessageId.make("hello"),
              text: "Hello",
              attachments: [],
              mode: "auto",
              createdBy: "agent",
              creationSource: "mcp",
            });
            if (access === "full-access" && (!grantsEnabled || granted)) {
              expect((yield* send).delivery).toBe("queued");
              expect(yield* threads.getThreadShell(shell.id)).toEqual(shell);
              expect((yield* threads.waitForThread({ ...target, timeoutMs: 1 })).threadId).toBe(
                shell.id,
              );
            } else {
              expect((yield* Effect.flip(send))._tag).toBe("ThreadManagementThreadNotFoundError");
              expect(yield* threads.getThreadShell(shell.id)).toBeNull();
            }
          }
        }).pipe(
          Effect.provideService(WorkspacePolicySource, ({ sessionId }) =>
            grantsEnabled && sessionId === "peer" ? { crossWorkspaceGrants: true } : undefined,
          ),
          Effect.provideService(PeerSenderKeys, {
            incoming: [{ sessionId: "peer", threadId: sender, digest }],
            outgoing: [],
          }),
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://peer.example/mcp", { headers: { "x-api-key": credential } }),
            ),
          ),
          Effect.provideService(McpInvocationContext, {
            environmentId,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 0,
            requestNamespace: "client:peer",
            thread: undefined,
            client: {
              sessionId: "peer",
              label: "Peer",
              linked: true,
              access,
              senderThread: {
                environmentId: EnvironmentId.make("laptop"),
                threadId: sender,
                title: "Plan",
              },
            },
          }),
        );
      }
      expect(delivered).toEqual([
        ...(!grantsEnabled ? [personalThread, companyThread] : []),
        personalThread,
        companyThread,
      ]);
      expect(yield* readScratchOwners).toEqual({ [companyThread]: company.id });
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect(
  "hides an unassigned No project thread from agents, granted peers and the local CLI",
  () =>
    Effect.gen(function* () {
      yield* put({ workspaces: [company] });
      yield* recordScratchOwner(companyThread, company.id);
      yield* recordScratchOwner(lostThread, "unassigned");
      const shells = [personalThread, companyThread, lostThread].map((id) => ({
        ...liveThreadShell(id),
        projectId: scratch,
      }));
      const delivered: ThreadId[] = [];
      const mocks = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
            getThreadShell: (id) => Effect.succeed(shells.find((shell) => shell.id === id) ?? null),
            listProjectThreads: () => Effect.succeed(shells),
            sendToThread: ({ threadId }) =>
              Effect.sync(() => {
                delivered.push(threadId);
                return { delivery: "queued" } as ThreadManagementSendResult;
              }),
          }),
          Layer.mock(OrchestratorV2)({}),
        ),
      );
      const [threads] = yield* makeAgentWorkspaceThreads(
        Context.get(mocks, ThreadManagementService),
        Context.get(mocks, OrchestratorV2),
        { listShells: () => Effect.succeed([]) },
      );
      const grants = yield* crossWorkspaceGrants;
      yield* grants.ready;
      yield* grants.grant(
        ThreadId.make("granted-orchestrator"),
        undefined,
        seededGrant(ThreadId.make("granted-orchestrator"), undefined),
      );
      const base = {
        environmentId,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
      };
      const callers: ReadonlyArray<McpInvocationContext["Service"]> = [
        {
          ...base,
          requestNamespace: "personal",
          thread: { threadId: personalThread } as never,
          client: undefined,
        },
        {
          ...base,
          requestNamespace: "granted",
          thread: { threadId: ThreadId.make("granted-orchestrator") } as never,
          client: undefined,
        },
        {
          ...base,
          requestNamespace: "cli",
          thread: undefined,
          client: { sessionId: "cli", label: "t3 CLI", access: "full-access" },
        },
      ];
      for (const caller of callers)
        yield* Effect.gen(function* () {
          expect(yield* threads.getThreadShell(lostThread)).toBeNull();
          const listed = (yield* threads.listProjectThreads({ includeSubagents: false })).map(
            (shell) => shell.id,
          );
          expect(listed).not.toContain(lostThread);
          const send = threads.sendToThread({
            threadId: lostThread,
            projectId: scratch,
            commandId: CommandId.make("send"),
            messageId: MessageId.make("hello"),
            text: "Hello",
            attachments: [],
            mode: "auto",
            createdBy: "agent",
            creationSource: "mcp",
          });
          expect((yield* Effect.flip(send))._tag).toBe("ThreadManagementThreadNotFoundError");
        }).pipe(Effect.provideService(McpInvocationContext, caller));
      expect(delivered).toEqual([]);
      // A granted thread still reaches the threads that have an owner; a CLI, which is no person, does not.
      yield* Effect.gen(function* () {
        expect(yield* threads.getThreadShell(companyThread)).toMatchObject({ id: companyThread });
      }).pipe(Effect.provideService(McpInvocationContext, callers[1]!));
      yield* Effect.gen(function* () {
        expect(yield* threads.getThreadShell(companyThread)).toBeNull();
      }).pipe(Effect.provideService(McpInvocationContext, callers[2]!));
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("refuses a fork from an unassigned thread, and gives its children no owner", () =>
  Effect.gen(function* () {
    yield* recordScratchOwner(lostThread, "unassigned");
    const shell = { ...liveThreadShell(lostThread), projectId: scratch };
    const wrap = yield* makeScratchCommandOwnership(() => Effect.succeed(shell));
    const fork = {
      type: "thread.fork",
      commandId: CommandId.make("fork"),
      sourceThreadId: lostThread,
    } as never;
    const ran: string[] = [];
    const refused = yield* Effect.flip(wrap(fork)(Effect.sync(() => ran.push("forked"))));
    expect(refused._tag).toBe("OrchestratorCommandRejectedError");
    expect(ran).toEqual([]);

    const beforeCreation = yield* makeScratchCreation;
    const child = ThreadId.make("child-of-lost");
    yield* beforeCreation([event(child, lostThread)]);
    expect((yield* readScratchOwners)[child]).toBe("unassigned");
  }).pipe(Effect.provide(testLayer)),
);

const event = (id: ThreadId, parentThreadId: ThreadId | null) => {
  const shell = liveThreadShell(id);
  return {
    type: "thread.created" as const,
    id: EventId.make(`event:${id}`),
    threadId: id,
    providerInstanceId: shell.providerInstanceId,
    occurredAt: shell.createdAt,
    payload: {
      ...shell,
      projectId: scratch,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
      lineage: {
        rootThreadId: companyThread,
        parentThreadId,
        relationshipToParent: parentThreadId ? ("fork" as const) : null,
      },
    },
  };
};

it.effect("assigns promptless MCP creations and forks before their event is committed", () =>
  Effect.gen(function* () {
    yield* recordScratchOwner(companyThread, company.id);
    const beforeCreation = yield* makeScratchCreation;
    const agent = {
      environmentId,
      capabilities: new Set<never>(),
      issuedAt: 0,
      requestNamespace: "test",
      thread: { threadId: companyThread } as NonNullable<McpInvocationContext["Service"]["thread"]>,
      client: undefined,
    };
    const child = ThreadId.make("mcp-child");
    const fork = ThreadId.make("new-fork");
    yield* beforeCreation([event(child, null)]).pipe(
      Effect.provideService(McpInvocationContext, agent),
    );
    yield* beforeCreation([event(fork, companyThread)]);
    expect(yield* readScratchOwners).toEqual({
      [companyThread]: company.id,
      [child]: company.id,
      [fork]: company.id,
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "requires workspace authority and refuses a launch that would retag an existing thread",
  () =>
    Effect.gen(function* () {
      yield* put({ workspaces: [company] });
      const enterprise = {
        ...company,
        id: "enterprise",
        kind: "enterprise" as const,
        relay: { origin: "https://enterprise.example.test", displayName: "Enterprise" },
      };
      yield* put({ workspaces: [enterprise] });
      const input = {
        threadId: companyThread,
        projectId: scratch,
        commandId: CommandId.make("launch"),
        scratchWorkspaceId: company.id,
      } as OrchestrationV2ThreadLaunchInput;
      const folders = yield* ManagedProjectFolders;
      const remote = { scopes: [AuthOrchestrationOperateScope] };
      const owner = { scopes: [AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope] };
      const empty = { getThreadShell: () => Effect.succeed(null) };
      const existing = { getThreadShell: () => Effect.succeed(liveThreadShell(companyThread)) };
      const launch = Effect.succeed("launched");
      expect(
        (yield* Effect.result(authorizeScratchLaunch(remote, input, empty, folders)(launch)))._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.result(authorizeScratchLaunch(owner, input, existing, folders)(launch)))
          ._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          authorizeScratchLaunch(
            owner,
            { ...input, scratchWorkspaceId: enterprise.id },
            empty,
            folders,
          )(launch),
        ))._tag,
      ).toBe("Failure");
      expect(yield* readScratchOwners).toEqual({});
      const beforeCreation = yield* makeScratchCreation;
      yield* authorizeScratchLaunch(
        owner,
        input,
        empty,
        folders,
      )(beforeCreation([event(companyThread, null)]));
      expect(yield* readScratchOwners).toEqual({ [companyThread]: company.id });
    }).pipe(Effect.provide(testLayer)),
);

it.effect("accepts a workspace's No project launch at an earlier root the server flags", () =>
  Effect.gen(function* () {
    yield* put({ workspaces: [company] });
    const legacy = ProjectId.make("legacy");
    const shell = (id: ProjectId, legacyScratch: boolean) =>
      Option.some({
        id,
        title: "No project",
        workspaceRoot: `/home/user-a/${id}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...(legacyScratch ? { legacyScratch: true as const } : {}),
      });
    const folders = yield* flaggedScratch.pipe(
      Effect.provideService(
        ProjectService,
        ProjectService.of({
          getShell: (id: ProjectId) => Effect.succeed(shell(id, id === legacy)),
        } as unknown as ProjectService["Service"]),
      ),
    );
    const owner = { scopes: [AuthOrchestrationOperateScope, AuthEnvironmentMaintainScope] };
    const empty = { getThreadShell: () => Effect.succeed(null) };
    const launch = (projectId: ProjectId) =>
      authorizeScratchLaunch(
        owner,
        {
          threadId: companyThread,
          projectId,
          commandId: CommandId.make("launch"),
          scratchWorkspaceId: company.id,
        } as OrchestrationV2ThreadLaunchInput,
        empty,
        folders,
      );
    expect((yield* Effect.result(launch(ProjectId.make("plain"))(Effect.void)))._tag).toBe(
      "Failure",
    );
    const beforeCreation = yield* makeScratchCreation;
    yield* launch(legacy)(beforeCreation([event(companyThread, null)]));
    expect(yield* readScratchOwners).toEqual({ [companyThread]: company.id });
  }).pipe(Effect.provide(testLayer)),
);

const phantom = ThreadId.make("phantom");
const landed = ThreadId.make("landed");
const reservedThread = ThreadId.make("reserved");
const raced = ThreadId.make("raced");

it.effect("drops unassigned marks of threads that do not exist, and only those", () =>
  Effect.gen(function* () {
    yield* writeOwnersFile(
      JSON.stringify({
        [phantom]: "unassigned",
        [landed]: "unassigned",
        [companyThread]: company.id,
      }),
    );
    yield* dropPhantomUnassigned(Effect.succeed(new Set<string>([landed])));
    expect(yield* readScratchOwners).toEqual({
      [landed]: "unassigned",
      [companyThread]: company.id,
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps the mark of an import that is still running, then of one that finished", () =>
  Effect.gen(function* () {
    yield* reserveUnassigned(reservedThread);
    yield* dropPhantomUnassigned(Effect.succeed(new Set<string>()));
    expect((yield* readScratchOwners)[reservedThread]).toBe("unassigned");
    yield* settleReservation(reservedThread, false);
    // The thread exists by now: the listing that finds it is read after the settlement.
    yield* dropPhantomUnassigned(Effect.succeed(new Set<string>([reservedThread])));
    expect((yield* readScratchOwners)[reservedThread]).toBe("unassigned");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("leaves everything when an import began or ended while the threads were listed", () =>
  Effect.gen(function* () {
    yield* reserveUnassigned(raced);
    const listing = Deferred.makeUnsafe<void>();
    const sweeping = yield* Effect.forkChild(
      dropPhantomUnassigned(Deferred.await(listing).pipe(Effect.as(new Set<string>()))),
    );
    yield* Effect.yieldNow;
    // The import finishes, creating its thread, after the listing was taken.
    yield* settleReservation(raced, false);
    yield* Deferred.succeed(listing, undefined);
    yield* Fiber.join(sweeping);
    expect((yield* readScratchOwners)[raced]).toBe("unassigned");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("settling a failed reservation clears only a mark that is still unassigned", () =>
  Effect.gen(function* () {
    yield* reserveUnassigned(phantom);
    yield* settleReservation(phantom, true);
    expect(yield* readScratchOwners).toEqual({});
    yield* reserveUnassigned(landed);
    yield* moveScratchOwner(landed, company.id);
    yield* settleReservation(landed, true);
    expect((yield* readScratchOwners)[landed]).toBe(company.id);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a client's subscription removes marks of threads that are gone first", () =>
  Effect.gen(function* () {
    yield* writeOwnersFile(JSON.stringify({ [phantom]: "unassigned", [landed]: "unassigned" }));
    const engine = {
      readShellSnapshot: () =>
        Effect.succeed(
          Effect.succeed({
            threads: [{ id: landed }],
            archivedThreads: [],
          } as never),
        ),
    };
    const first = yield* Stream.runHead(
      scratchOwnershipRpcHandlers(Effect.succeed(true))[
        BANNERET_WORKSPACES_WS_METHODS.scratchOwners
      ](),
    ).pipe(Effect.provideService(OrchestratorV2, engine as never));
    expect(first).toEqual(Option.some({ [landed]: "unassigned" }));
  }).pipe(Effect.provide(testLayer)),
);

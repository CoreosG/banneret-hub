// oxlint-disable effecttsgo/node-builtin-import -- a local company tracker.
// Take, Release and thread linking against a company's task source, with a fake tracker that behaves as the
// plugin template's does (its task ids are its own) and remembers idempotency keys.
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  TASK_LEASE_WS_METHODS,
  ProjectId,
  RunId,
  TaskLeaseError,
  ProviderInstanceId,
  threadIssueKeysEqual,
  ThreadId,
  type BanneretFeedState,
  type TakeChoice,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { McpServer } from "effect/ai";

import { ServerConfig } from "../../config.ts";
import { IssueService } from "../../issue/IssueService.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { HandlersLayer } from "../../mcp/McpToolAccess.ts";
import { idleThreadProjection } from "../../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { currentWorkAuthority } from "../workAuthority.ts";
import { recordTestPersonAuthority } from "../workAuthority.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { BanneretAgentRelays } from "../agents/AgentRelays.ts";
import * as AgentHandlers from "../agents/handlers.ts";
import { AgentToolkit } from "../agents/tools.ts";
import { rpcHandlers, LeaseService, type LeaseServiceShape } from "../lease/LeaseService.ts";
import { requireNoThreadLease } from "../lease/ThreadLeaseOwnership.ts";
import { approvalMachine } from "../plugins/approvals.ts";
import { pluginSource, setLevel, toolkitSource } from "../plugins/levels.ts";
import { readIntents } from "./handoffIntents.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import * as Workspaces from "../Workspaces.ts";
import { Features } from "../Features.ts";
import { BanneretEnrolment, relayHash, type RelayEnrolment } from "../relay/Enrolment.ts";
import { sandboxPolicyFixture, withBoards } from "../lease/leaseTracker.testkit.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { taskIdForLinks } from "../relay/Snapshot.ts";
import { WorkflowDocuments } from "../relay/WorkflowDocument.ts";
import {
  environmentId,
  external,
  inThread,
  makeHub,
  nextApproval,
  ORIGIN,
  shellOf,
} from "./company.testkit.ts";
import { writeSavedOwnership } from "./ownership.ts";
import * as ProviderLeases from "./providerLeases.ts";
import { offeredToThread, REQUIRED } from "./filters.ts";
import { SOURCE_TIMEOUTS } from "./sourceClient.ts";
import { linkFor, transition } from "./taskLink.ts";
import { applyCredential } from "./tokens.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { listAsks } from "../safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: listAsks("fixture_tasks_claim", "fixture_tasks_release"),
  deviceConfirmation: true,
}));

const refOf = (key: string, tracker = "fixture_jira") => ({
  tracker,
  host: "jira.example.test",
  scope: "PLAT",
  key,
  url: `https://jira.example.test/browse/${key}`,
});
const cardOf = (id: string, key: string) => ({
  task: {
    id,
    title: `Task ${key}`,
    ref: refOf(key),
    openedAt: "2026-11-20T09:00:00Z",
    closedAt: null,
  },
  kind: "task",
  column: "ready",
  status: "open",
  statusWhy: "Open.",
  assignees: [],
  prs: [],
  restsOn: [],
});
type Card = ReturnType<typeof cardOf> & { lease?: object; lastRelease?: object };

interface ToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly authorization: string | undefined;
}

/** The company tracker. `silent` writes are applied and then never answered. */
const tracker = Effect.gen(function* () {
  const state = {
    cards: [cardOf("T1", "PLAT-1"), cardOf("T2", "PLAT-2")] as Card[],
    calls: [] as ToolCall[],
    claimsApplied: 0,
    silent: 0,
    failedReads: 0,
    silentReads: 0,
    beforeRead: undefined as (() => Promise<void>) | undefined,
    beforeClaim: undefined as (() => Promise<void>) | undefined,
    afterClaim: undefined as (() => void) | undefined,
    readOnlyClaim: false,
    offers: ["tasks_list_boards", "tasks_list_tasks", "tasks_read", "tasks_claim", "tasks_release"],
    answers: new Map<string, object>(),
  };
  const holder = (card: Card) => (card.lease as { holder: { login: string } } | undefined)?.holder;
  const run = (name: string, args: Record<string, unknown>, actor: string): object => {
    if (name === "tasks_list_boards") return { boards: [{ id: "PLAT", title: "Platform" }] };
    if (name === "tasks_list_tasks") return { tasks: state.cards };
    const card = state.cards.find((one) => one.task.id === args.taskId);
    if (!card) throw new Error("Unknown task");
    if (name === "tasks_read") return card;
    const known = state.answers.get(String(args.idempotencyKey));
    if (known) return known;
    let answer: object;
    if (name === "tasks_claim") {
      if (holder(card)) answer = { status: holder(card)!.login === actor ? "claimed" : "conflict" };
      else {
        card.lease = {
          holder: { id: actor, login: actor },
          state: "active",
          claim: args.idempotencyKey,
          machineLabel: args.machineLabel,
        };
        state.claimsApplied += 1;
        answer = { status: "claimed" };
      }
    } else if (name === "tasks_release_delegated") {
      const lease = card.lease as { claim?: string; holder: { id: string } } | undefined;
      if (lease?.claim !== args.claim || lease?.holder.id !== args.holderId)
        answer = { status: "claim_changed" };
      else {
        delete card.lease;
        answer = { status: "released" };
      }
    } else if (name === "tasks_takeover") {
      card.lease = {
        ...card.lease,
        takeover: { by: actor, deadline: "2026-11-21T10:00:00Z" },
      };
      answer = { status: "pending" };
    } else if (holder(card)?.login !== actor) answer = { status: "not_holder" };
    else {
      delete card.lease;
      card.lastRelease = {
        by: { id: actor, login: actor },
        at: "2026-11-20T10:00:00Z",
        reason: args.reason,
        freeToContinue: args.freeToContinue,
        ...(args.note ? { note: args.note } : {}),
      };
      answer = { status: "released" };
    }
    if (typeof args.idempotencyKey === "string") state.answers.set(args.idempotencyKey, answer);
    return answer;
  };
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeHttp.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const authorization = request.headers.authorization;
        if (rpc.id === undefined) return void response.writeHead(202).end();
        let result: object;
        if (rpc.method === "tools/list")
          result = {
            tools: state.offers.map((name) => ({
              name: "fixture_" + name,
              ...(state.readOnlyClaim && name.toLowerCase() === "tasks_claim"
                ? { annotations: { readOnlyHint: true } }
                : {}),
            })),
          };
        else if (rpc.method === "tools/call") {
          const listed = String(rpc.params.name).replace(/^fixture_/, "");
          // A tool is called by the name it was listed under; the fake reads it by its contract name.
          if (!state.offers.includes(listed)) {
            response.setHeader("content-type", "application/json");
            return void response.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: rpc.id,
                result: { content: [{ type: "text", text: "Unknown tool" }], isError: true },
              }),
            );
          }
          const name = listed.replace(/^tasks_/i, "tasks_");
          state.calls.push({ name, args: rpc.params.arguments, authorization });
          try {
            if (name === "tasks_read") {
              await state.beforeRead?.();
              if (state.failedReads > 0) {
                state.failedReads -= 1;
                throw new Error("Tracker temporarily unavailable");
              }
              if (state.silentReads > 0) {
                state.silentReads -= 1;
                return;
              }
            }
            if (name === "tasks_claim") await state.beforeClaim?.();
            const structuredContent = run(
              name,
              rpc.params.arguments,
              authorization === "Bearer requester-token"
                ? "requester"
                : authorization === "Bearer second-token"
                  ? "second-member"
                  : "member-a",
            );
            if (name === "tasks_claim") state.afterClaim?.();
            if (state.silent > 0 && /^tasks_(claim|release)/.test(name)) {
              state.silent -= 1;
              return;
            }
            result = { content: [{ type: "text", text: "done" }], structuredContent };
          } catch (error) {
            result = { content: [{ type: "text", text: (error as Error).message }], isError: true };
          }
        } else
          result = { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "a" } };
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );
  const address = server.address() as { port: number };
  return {
    state,
    url: `http://127.0.0.1:${address.port}/mcp`,
    writes: () => state.calls.filter((c) => /tasks_(claim|release)/.test(c.name)),
    holder: (id: string) => holder(state.cards.find((c) => c.task.id === id)!)?.login,
  };
});

const hub = makeHub(McpServer.McpServer);

/** The thread's saved issue links, which are the whole of the linking state. */
const threadLinks = (threadId: ThreadId, links: ThreadIssueLink[]) => ({
  shell: () => Effect.sync(() => ({ ...shellOf(threadId), issues: [...links] })),
  issues: ThreadIssueService.of({
    link: ({ ref, ...input }) =>
      Effect.sync(() => {
        const { projectId, tracker, host, scope, key } = ref;
        links.push({
          tracker,
          host,
          scope,
          key,
          projectId: projectId!,
          url: input.url,
          displayKey: input.displayKey,
          title: input.title,
          source: input.source,
          linkedAt: "2026-11-20T10:00:00.000Z",
        });
        return { alreadyLinked: false };
      }),
    unlink: ({ key }) =>
      Effect.sync(() => {
        const index = links.findIndex((link) => threadIssueKeysEqual(link, key));
        if (index >= 0) links.splice(index, 1);
        return { wasLinked: index >= 0 };
      }),
    linkedThreads: () => Effect.succeed({ threads: [] }),
  }),
});

/**
 * A relay board whose ids are the relay's own (`r1`, `r2`): the source's ids are `T1`, `T2`. `PLAT-9`
 * is on the board but not shown to this person by the source.
 */
const relayCards = [cardOf("r1", "PLAT-1"), cardOf("r2", "PLAT-2"), cardOf("r9", "PLAT-9")];
const feed = {
  ...BanneretRelayFeed.defaultValue(),
  events: () =>
    Stream.make({
      board: {
        value: { boards: [{ board: { cards: relayCards } }] },
      },
    } as unknown as BanneretFeedState),
};

const neverGitHub = new Proxy({} as LeaseServiceShape, {
  get: () => () => Effect.die("A company's task reached Banneret's GitHub leases."),
});
const handoffDependencies = (isScratch: boolean) =>
  Layer.mergeAll(
    Layer.mock(OrchestratorV2)({}),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/unused",
      isScratchProject: () => Effect.succeed(isScratch),
    }),
    Layer.mock(ServerSettingsService)({}),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: () => Effect.succeed(null),
    }),
  );

const setUp = (
  name: string,
  links: ThreadIssueLink[] = [],
  shared?: Effect.Success<typeof tracker>,
  token = "member-a-token",
) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make(name);
    const company = shared ?? (yield* tracker);
    const thread = threadLinks(threadId, links);
    const t = yield* hub({ threadId, url: company.url, auth: "bearer_per_person" }).pipe(
      Effect.provideService(ThreadIssueService, thread.issues),
      Effect.provideService(ThreadManagementService, {
        getThreadShell: thread.shell,
        getThreadRecords: () => Effect.sync(() => idleThreadProjection(shellOf(threadId))),
      } as unknown as ThreadManagementService["Service"]),
    );
    const signIn = (token: string) =>
      applyCredential(ORIGIN, "fixture-gw", {
        type: "signed_in",
        credential: { url: company.url, status: "signed_in", kind: "bearer", token },
      });
    yield* signIn(token);
    yield* t.publish({ tasks: external("fixture-gw") });
    return { threadId, company, t, links, signIn };
  });

const input = (taskId: string) => ({
  // Everything but the board id is the client's to invent. The server must not route on it.
  tracker: "external" as never,
  host: "tasks.example.test",
  scope: "-",
  key: "-",
  relayOrigin: ORIGIN,
  taskId,
});
const releaseOf = (taskId: string) => ({
  ...input(taskId),
  reason: "handing_over" as const,
  freeToContinue: true,
  note: "Next: review.",
});

const rpc = {
  check: (taskId: string) => rpcHandlers[TASK_LEASE_WS_METHODS.check](input(taskId)),
  take: (taskId: string, send: boolean | TakeChoice = false) =>
    rpcHandlers[TASK_LEASE_WS_METHODS.take]({
      ...input(taskId),
      ...(send && {
        handoffTaskId: taskId,
        choice: send === true ? ({ kind: "send_to_orchestrator" } as const) : send,
      }),
    }),
  release: (taskId: string) => rpcHandlers[TASK_LEASE_WS_METHODS.release](releaseOf(taskId)),
  finish: (taskId: string) => rpcHandlers[TASK_LEASE_WS_METHODS.finish](input(taskId)),
  withdraw: (taskId: string) => rpcHandlers[TASK_LEASE_WS_METHODS.withdraw](input(taskId)),
};

const enrolledAs = (
  login: string,
  permissions: readonly string[] = [],
  namedPermissions?: readonly string[],
  machineId = "machine-a",
) => ({
  ...BanneretEnrolment.defaultValue(),
  relay: () => Effect.succeed(sandboxPolicyFixture() as unknown as RelayEnrolment),
  status: () =>
    Effect.succeed({
      state: "configured" as const,
      workspaceId: "ent-fixture",
      machineId,
      label: machineId,
      relayOrigin: ORIGIN,
      me: {
        id: login,
        login,
        admission: "member" as const,
        role: { id: "staff", name: "Staff" },
        permissions,
        ...(namedPermissions && { namedPermissions }),
      },
    }),
});

const run = <A, E, R>(
  name: string,
  body: Effect.Effect<A, E, R>,
  project: "scratch" | "named" = "scratch",
) =>
  inThread(
    ThreadId.make(name),
    body.pipe(
      Effect.provideService(BanneretRelayFeed, feed),
      Effect.provideService(LeaseService, neverGitHub),
      Effect.provideService(BanneretEnrolment, enrolledAs("member-a")),
      Effect.provide(handoffDependencies(project === "scratch")),
    ),
  );

describe("take and release against a company's tracker", () => {
  const onePlace = {
    get: () => ({ releaseReasons: null, pauseLabel: null, maxLeasesPerPerson: 1 }),
    set: () => {},
  };
  const withEmptyBoard = () => ({
    ...enrolledAs("member-a"),
    relay: () =>
      Effect.succeed(withBoards(sandboxPolicyFixture(), []) as unknown as RelayEnrolment),
  });

  it.live("counts resolved tracker tasks across board and agent claims until release", () =>
    run(
      "provider-limit",
      Effect.gen(function* () {
        const { company, t } = yield* setUp("provider-limit");
        expect((yield* rpc.take("r1")).outcome).toBe("taken");
        expect((yield* Effect.flip(rpc.take("r2"))).message).toContain("limit here is 1");
        expect((yield* t.call("fixture_tasks_claim", { taskId: "T2" })).text).toContain(
          "limit here is 1",
        );
        expect(company.writes()).toHaveLength(1);
        yield* rpc.release("r1");
        expect((yield* t.call("fixture_tasks_claim", { taskId: "T2" })).text).toContain("claimed");
        expect((yield* Effect.flip(rpc.take("r1"))).message).toContain("limit here is 1");
        yield* t.call("fixture_tasks_release", {
          taskId: "T2",
          reason: "done",
          freeToContinue: false,
        });
        expect((yield* rpc.take("r1")).outcome).toBe("taken");
      }).pipe(
        Effect.provideService(WorkflowDocuments, onePlace),
        Effect.provideService(BanneretEnrolment, withEmptyBoard()),
      ),
      "named",
    ),
  );

  it.live(
    "a rejected repeat preserves the previous claim, a rejected first attempt frees capacity",
    () =>
      run(
        "provider-repeat-limit",
        Effect.gen(function* () {
          const { company } = yield* setUp("provider-repeat-limit");
          const reject = async () => {
            throw new Error("Tracker refused");
          };
          company.state.beforeClaim = reject;
          expect((yield* Effect.flip(rpc.take("r2"))).message).toContain("Tracker refused");
          company.state.beforeClaim = undefined;
          expect((yield* rpc.take("r1")).outcome).toBe("taken");
          company.state.beforeClaim = reject;
          expect((yield* Effect.flip(rpc.take("r1"))).message).toContain("Tracker refused");
          company.state.beforeClaim = undefined;
          expect((yield* Effect.flip(rpc.take("r2"))).message).toContain("limit here is 1");
        }).pipe(
          Effect.provideService(WorkflowDocuments, onePlace),
          Effect.provideService(BanneretEnrolment, withEmptyBoard()),
        ),
      ),
  );

  it.live("an unanswered tracker claim still counts while the person retries", () =>
    run(
      "provider-silent-limit",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-silent-limit");
        const limit = SOURCE_TIMEOUTS.exchangeMs;
        yield* Effect.acquireRelease(
          Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = 300)),
          () => Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = limit)),
        );
        company.state.silent = 2;
        expect((yield* Effect.flip(rpc.take("r1"))).message).toContain("may have gone through");
        expect((yield* Effect.flip(rpc.take("r2"))).message).toContain("limit here is 1");
        expect((yield* rpc.take("r1")).outcome).toBe("taken");
        expect(company.state.claimsApplied).toBe(1);
      }).pipe(
        Effect.provideService(WorkflowDocuments, onePlace),
        Effect.provideService(BanneretEnrolment, withEmptyBoard()),
      ),
    ),
  );

  it.live("only one simultaneous claim reaches the tracker for the last place", () =>
    run(
      "provider-race-limit",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-race-limit");
        const results = yield* Effect.all(
          [Effect.result(rpc.take("r1")), Effect.result(rpc.take("r2"))],
          { concurrency: 2 },
        );
        expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
        expect(company.writes()).toHaveLength(1);
        expect(company.state.claimsApplied).toBe(1);
      }).pipe(
        Effect.provideService(WorkflowDocuments, onePlace),
        Effect.provideService(BanneretEnrolment, withEmptyBoard()),
      ),
    ),
  );

  it.live("a lost claim does not block a different task", () =>
    run(
      "provider-conflict-limit",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-conflict-limit");
        company.state.cards[0]!.lease = { holder: { login: "other" }, state: "active" };
        expect((yield* rpc.take("r1")).outcome).toBe("lost");
        expect((yield* rpc.take("r2")).outcome).toBe("taken");
      }).pipe(
        Effect.provideService(WorkflowDocuments, onePlace),
        Effect.provideService(BanneretEnrolment, withEmptyBoard()),
      ),
    ),
  );

  it.live("uses the source's advertised takeover tool and reads the notice back", () =>
    run(
      "provider-takeover",
      Effect.gen(function* () {
        const { company, signIn } = yield* setUp("provider-takeover");
        yield* signIn("requester-token");
        company.state.cards[0]!.lease = {
          holder: { login: "holder" },
          state: "stale",
          takeoverAllowed: true,
        };
        const owner = yield* ProviderLeases.externalTasks(ORIGIN);
        if (!owner) throw new Error("Missing task source");
        expect((yield* ProviderLeases.check(input("r1"), owner)).actions.takeover).toBeUndefined();
        company.state.offers.push("tasks_takeover");
        expect((yield* ProviderLeases.check(input("r1"), owner)).actions.takeover).toBe(true);
        const result = yield* ProviderLeases.takeover(input("r1"), owner);
        expect(result).toMatchObject({
          outcome: "takeover_pending",
          status: { lease: { holder: "holder" }, takeover: { by: "requester" } },
        });
        expect(company.state.calls.filter(({ name }) => name === "tasks_takeover")).toEqual([
          {
            name: "tasks_takeover",
            args: { taskId: "T1", idempotencyKey: expect.any(String) },
            authorization: "Bearer requester-token",
          },
        ]);
      }).pipe(
        Effect.provideService(WorkflowDocuments, {
          get: () => ({
            releaseReasons: null,
            pauseLabel: null,
            leaseTakeover: { objectionSeconds: 86400 },
          }),
          set: () => {},
        }),
      ),
    ),
  );

  it.live("takes and releases with the person's own sign-in, never through Banneret's leases", () =>
    run(
      "provider-take",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-take");
        const before = yield* rpc.check("r1");
        expect(before).toMatchObject({
          availability: "available",
          viewer: null,
          lease: null,
          actions: { take: true, release: false, finish: false, withdraw: false },
        });

        const taken = yield* rpc.take("r1");
        expect(taken).toMatchObject({
          outcome: "taken",
          status: { lease: { holder: "member-a" }, actions: { take: false, release: true } },
        });
        const claim = company.writes()[0]!;
        // The relay's id is not the source's: the claim names the source's own.
        expect(claim.args.taskId).toBe("T1");
        expect(claim.args.idempotencyKey).toEqual(expect.any(String));
        expect(company.state.calls.every((c) => c.authorization === "Bearer member-a-token")).toBe(
          true,
        );

        const released = yield* rpc.release("r1");
        expect(released).toMatchObject({
          outcome: "released",
          status: { lease: null, lastRelease: { by: "member-a", note: "Next: review." } },
        });
        expect(company.writes()[1]!.args).toMatchObject({
          taskId: "T1",
          reason: "handing_over",
          freeToContinue: true,
        });
        expect(company.writes()[1]!.args.idempotencyKey).not.toBe(claim.args.idempotencyKey);

        expect(yield* Effect.flip(rpc.finish("r1"))).toMatchObject({
          detail: "Example gateway owns claims here. There is nothing to finish or withdraw.",
        });
        expect((yield* Effect.flip(rpc.withdraw("r1"))).reason).toBe("unavailable");
      }),
    ),
  );

  it.live(
    "routes a successful button Take and its release note to the designated orchestrator",
    () =>
      run(
        "provider-route",
        Effect.gen(function* () {
          const { company, threadId } = yield* setUp("provider-route");
          yield* rpc.take("r1");
          yield* rpc.release("r1");
          yield* saveDesignations("ent-fixture", { main: threadId, projects: {} });
          const sent: { threadId: ThreadId; text: string }[] = [];
          const threads = yield* ThreadManagementService;
          const projects = yield* ProjectService;
          const take = (taskId: string, send: boolean) =>
            rpc.take(taskId, send).pipe(
              Effect.provideService(ProjectService, {
                ...projects,
                listShells: () => Effect.succeed([]),
              }),
              Effect.provideService(ThreadManagementService, {
                ...threads,
                sendToThread: (input) =>
                  Effect.sync(() => {
                    sent.push(input);
                    return {} as Effect.Success<ReturnType<typeof threads.sendToThread>>;
                  }),
              }),
            );
          expect(yield* take("r1", true)).toMatchObject({
            outcome: "taken",
            destination: { kind: "sent", threadId },
          });
          expect(sent).toHaveLength(1);
          expect(sent[0]).toMatchObject({ threadId });
          expect(sent[0]?.text).toContain('"task":"r1"');
          expect(sent[0]?.text).toContain('"repository":"PLAT"');
          expect(sent[0]?.text).toContain('"lastReleaseNote":"Next: review."');
          expect(sent[0]?.text).toContain("banneret_route_task");
          expect(yield* take("r2", false)).toMatchObject({ outcome: "taken" });
          expect(yield* take("r1", true)).toMatchObject({
            outcome: "lost",
            detail: "Already taken on machine-a.",
          });
          yield* rpc.release("r2");
          const routingOff = Effect.provideService(Features, {
            ...Features.defaultValue(),
            enabled: (feature) => Effect.succeed(feature !== "orchestrators"),
          });
          // Send is refused before the claim; claiming alone still works.
          expect(yield* Effect.flip(take("r2", true).pipe(routingOff))).toMatchObject({
            reason: "no_orchestrator",
          });
          expect(company.state.claimsApplied).toBe(3);
          const withRoutingOff = yield* rpc.take("r2", { kind: "claim_only" }).pipe(routingOff);
          expect(withRoutingOff).toMatchObject({
            outcome: "taken",
            destination: { kind: "claimed" },
          });
          expect(withRoutingOff).not.toHaveProperty("handoffFailure");
          expect(sent).toHaveLength(1);
          expect(company.state.claimsApplied).toBe(4);
        }),
      ),
  );

  it.live.each(["agent", "orchestrator"])("takes a plugin-owned task from a %s thread", (kind) =>
    run(
      "provider-tool-" + kind,
      Effect.gen(function* () {
        const { company, threadId } = yield* setUp("provider-tool-" + kind);
        if (kind === "orchestrator")
          yield* saveDesignations("ent-fixture", { main: threadId, projects: {} });
        const links: ThreadIssueLink[] = [];
        const agent = {
          environmentId,
          requestNamespace: "test",
          thread: {
            threadId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "test",
          },
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          client: undefined,
        };
        const feedForSource = {
          ...feed,
          elsewhere: () => Effect.succeed({ tasks: external("fixture-gw") }),
        };
        const toolCall = Effect.gen(function* () {
          const toolkit = yield* AgentToolkit;
          const parts = yield* toolkit
            .handle("banneret_lease_take", { taskId: "r1" })
            .pipe(Stream.unwrap, Stream.runCollect);
          return parts.at(-1)?.result;
        }).pipe(
          Effect.provide(HandlersLayer.layer(AgentHandlers.layer)),
          Effect.provideService(McpInvocationContext, agent),
          Effect.provideService(IssueService, IssueService.of({} as IssueService["Service"])),
          Effect.provideService(ThreadIssueService, threadLinks(threadId, links).issues),
          Effect.provideService(BanneretRelayFeed, feedForSource),
          Effect.provide(
            Layer.mock(BanneretAgentRelays)({
              forThread: () =>
                Effect.succeed({
                  relayOrigin: ORIGIN,
                  company: "Workspace",
                  me: { login: "member-a", permissions: [] },
                  projectId: ProjectId.make("project:mcp-test"),
                }),
            }),
          ),
        );
        yield* setLevel(threadId, toolkitSource, "read_write");
        for (const level of ["read", "none"] as const) {
          yield* setLevel(threadId, pluginSource("co-fixture-gw"), level);
          const denied = yield* Effect.result(toolCall);
          expect(JSON.stringify(denied)).toContain("Write access to Example gateway is required");
          expect(company.writes()).toHaveLength(0);
        }
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");
        const result = yield* toolCall;
        expect(result).toMatchObject({
          outcome: "taken",
          status: { lease: { holder: "member-a" } },
        });
        expect(result).not.toHaveProperty("orchestratorThreadId");
        expect(links).toMatchObject([{ key: "PLAT-1", source: "agent" }]);
        expect(company.writes()).toHaveLength(1);
      }),
    ),
  );

  it.live("lets the source settle a race between two machines with different sign-ins", () =>
    run(
      "provider-race-first",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-race-first");
        const second = run(
          "provider-race-second",
          Effect.gen(function* () {
            yield* setUp("provider-race-second", [], company, "second-token");
            return yield* rpc.take("r1");
          }).pipe(Effect.provideService(BanneretEnrolment, enrolledAs("second-member"))),
        );
        const [firstResult, secondResult] = yield* Effect.all([rpc.take("r1"), second], {
          concurrency: 2,
        });
        expect([firstResult.outcome, secondResult.outcome].sort()).toEqual(["lost", "taken"]);
        expect(company.state.claimsApplied).toBe(1);
        expect(
          company
            .writes()
            .map((call) => call.authorization)
            .sort(),
        ).toEqual(["Bearer member-a-token", "Bearer second-token"]);
        expect(firstResult.status.lease?.holder).toBe(secondResult.status.lease?.holder);
      }),
    ),
  );

  it.live("dispatches once when two machines claim with the same login", () =>
    run(
      "same-login-a",
      Effect.gen(function* () {
        const first = yield* setUp("same-login-a");
        const sent: ThreadId[] = [];
        let arrived = 0;
        let bothArrived!: () => void;
        const barrier = new Promise<void>((resolve) => {
          bothArrived = resolve;
        });
        first.company.state.beforeClaim = async () => {
          if (++arrived === 2) bothArrived();
          await barrier;
        };
        const take = (threadId: ThreadId) =>
          Effect.gen(function* () {
            yield* saveDesignations("ent-fixture", { main: threadId, projects: {} });
            const threads = yield* ThreadManagementService;
            const projects = yield* ProjectService;
            return yield* rpc.take("r1", true).pipe(
              Effect.provideService(ProjectService, {
                ...projects,
                listShells: () => Effect.succeed([]),
              }),
              Effect.provideService(ThreadManagementService, {
                ...threads,
                sendToThread: (input) =>
                  Effect.sync(() => {
                    sent.push(input.threadId);
                    return {} as Effect.Success<ReturnType<typeof threads.sendToThread>>;
                  }),
              }),
            );
          });
        const second = run(
          "same-login-b",
          Effect.gen(function* () {
            const { threadId } = yield* setUp("same-login-b", [], first.company);
            return yield* take(threadId);
          }).pipe(
            Effect.provideService(
              BanneretEnrolment,
              enrolledAs("member-a", [], undefined, "machine-b"),
            ),
          ),
        );
        const results = yield* Effect.all([take(first.threadId), second], { concurrency: 2 });
        expect(results.map((result) => result.outcome).sort()).toEqual(["lost", "taken"]);
        const winner = results[0]!.outcome === "taken" ? 0 : 1;
        expect(sent).toEqual([ThreadId.make(winner === 0 ? "same-login-a" : "same-login-b")]);
        expect(results[1 - winner]?.detail).toBe(
          `Already taken on machine-${winner === 0 ? "a" : "b"}.`,
        );
        expect(first.company.writes()).toHaveLength(2);
        expect(first.company.state.claimsApplied).toBe(1);
      }),
    ),
  );

  it.live.each(["current", "temporarily unreadable", "released", "reassigned"] as const)(
    "recovers a handoff after interruption and restart when the claim is %s",
    (state) =>
      run(
        "restart",
        Effect.gen(function* () {
          const company = yield* tracker;
          const accepted = yield* Deferred.make<void>();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { threadId } = yield* setUp("restart", [], company);
              yield* saveDesignations("ent-fixture", { main: threadId, projects: {} });
              company.state.silent = 1;
              company.state.afterClaim = () => {
                Deferred.doneUnsafe(accepted, Effect.void);
              };
              const projects = yield* ProjectService;
              const disconnected = yield* rpc.take("r1", true).pipe(
                Effect.provideService(ProjectService, {
                  ...projects,
                  listShells: () => Effect.succeed([]),
                }),
                Effect.forkChild,
              );
              yield* Deferred.await(accepted);
              yield* Fiber.interrupt(disconnected);
            }),
          );
          expect(yield* readIntents()).toHaveLength(1);
          const { threadId } = yield* setUp("restart", [], company);
          const current = state === "current" || state === "temporarily unreadable";
          if (!current) yield* rpc.release("r1");
          if (state === "temporarily unreadable") company.state.failedReads = 1;
          if (state === "reassigned") yield* rpc.take("r1");
          const sent: ThreadId[] = [];
          const threads = yield* ThreadManagementService;
          const projects = yield* ProjectService;
          const recover = ProviderLeases.recoverHandoffs().pipe(
            Effect.provideService(ProjectService, {
              ...projects,
              listShells: () => Effect.succeed([]),
            }),
            Effect.provideService(ThreadManagementService, {
              ...threads,
              sendToThread: (input) =>
                Effect.sync(() => {
                  sent.push(input.threadId);
                  return {} as Effect.Success<ReturnType<typeof threads.sendToThread>>;
                }),
            }),
          );
          yield* recover;
          if (state === "temporarily unreadable") {
            expect(yield* readIntents()).toHaveLength(1);
            expect(sent).toEqual([]);
            yield* recover;
          }
          yield* recover;
          expect(yield* readIntents()).toEqual([]);
          expect(sent).toEqual(current ? [threadId] : []);
          expect(company.state.claimsApplied).toBe(state === "reassigned" ? 2 : 1);
        }),
      ),
  );

  it.live("recovers a start-here choice into the project it named, not the orchestrator", () =>
    run(
      "restart-here",
      Effect.gen(function* () {
        const company = yield* tracker;
        const accepted = yield* Deferred.make<void>();
        const repo = ProjectId.make("repo");
        const model = { instanceId: ProviderInstanceId.make("codex"), model: "m" };
        const choice: TakeChoice = {
          kind: "start_here",
          place: { kind: "project", projectId: repo },
          model,
        };
        yield* Workspaces.put({
          workspaces: [
            {
              id: "ent-fixture",
              name: "Company",
              kind: "enterprise",
              updatedAt: "2026-11-20T00:00:00Z",
              projectKeys: [`path:${environmentId}:/repo`],
              relay: { origin: ORIGIN, displayName: "Company" },
            },
          ],
        });
        const sent: { threadId: ThreadId; projectId: ProjectId }[] = [];
        const launched: ProjectId[] = [];
        const threads = yield* ThreadManagementService;
        const projects = yield* ProjectService;
        const project = { id: repo, workspaceRoot: "/repo", title: "Repo" } as never;
        const withProject = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(ProjectService, {
              ...projects,
              getShell: () => Effect.succeedSome(project),
            }),
            Effect.provideService(ServerSettingsService, {
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            } as never),
            Effect.provideService(ThreadLaunchService, {
              launch: (launch: { projectId: ProjectId }) =>
                Effect.sync(() => {
                  launched.push(launch.projectId);
                  return { threadId: ThreadId.make("started") };
                }),
            } as never),
            Effect.provideService(ThreadManagementService, {
              ...threads,
              sendToThread: (input) =>
                Effect.sync(() => {
                  sent.push({ threadId: input.threadId, projectId: input.projectId });
                  return {} as Effect.Success<ReturnType<typeof threads.sendToThread>>;
                }),
            }),
          );
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* setUp("restart-here", [], company);
            company.state.silent = 1;
            company.state.afterClaim = () => {
              Deferred.doneUnsafe(accepted, Effect.void);
            };
            const disconnected = yield* withProject(rpc.take("r1", choice)).pipe(Effect.forkChild);
            yield* Deferred.await(accepted);
            yield* Fiber.interrupt(disconnected);
          }),
        );
        expect(yield* readIntents()).toHaveLength(1);
        expect(launched).toEqual([]);
        yield* setUp("restart-here", [], company);
        yield* withProject(ProviderLeases.recoverHandoffs());
        expect(yield* readIntents()).toEqual([]);
        expect(launched).toEqual([repo]);
        expect(sent).toEqual([{ threadId: "started", projectId: repo }]);
      }),
      "named",
    ),
  );

  it.live("releases another's claim only when the source and the relay both allow it", () =>
    run(
      "provider-delegated",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-delegated");
        const hold = (claim: string, releaseAllowed = true) => {
          company.state.cards[0]!.lease = {
            holder: { id: "other", login: "other" },
            state: "active",
            claim,
            releaseAllowed,
          };
        };
        const delegatedRelease = { claim: "claim-1", holderId: "other" };
        const release = rpcHandlers[TASK_LEASE_WS_METHODS.release]({
          ...releaseOf("r1"),
          delegatedRelease,
        });
        const granted = enrolledAs("member-a", ["leases.releaseOthers"], ["leases.releaseOthers"]);
        const ungranted = enrolledAs("member-a", [], ["leases.releaseOthers"]);
        const base = company.state.offers;
        const offering = [...base, "tasks_release_delegated"];
        for (const [offers, allowed, enrolment] of [
          [base, true, granted],
          [offering, false, granted],
          [offering, true, ungranted],
        ] as const) {
          company.state.offers = offers;
          hold("claim-1", allowed);
          const as = Effect.provideService(BanneretEnrolment, enrolment);
          expect((yield* rpc.check("r1").pipe(as)).actions.delegatedRelease).toBeUndefined();
          expect((yield* Effect.flip(release.pipe(as))).message).toContain(
            "You cannot release this claim",
          );
        }
        const as = Effect.provideService(BanneretEnrolment, granted);
        company.state.offers = offering;

        // The holder claimed again after the person looked.
        hold("claim-2");
        expect((yield* Effect.flip(release.pipe(as))).message).toContain("It may have changed");
        expect(company.writes()).toHaveLength(0);

        // Applied but never answered, then claimed again: the repeat carries the same key.
        hold("claim-1");
        expect((yield* rpc.check("r1").pipe(as)).actions).toMatchObject({
          release: false,
          delegatedRelease,
        });
        const limit = SOURCE_TIMEOUTS.exchangeMs;
        yield* Effect.acquireRelease(
          Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = 300)),
          () => Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = limit)),
        );
        company.state.silent = 2;
        expect((yield* Effect.flip(release.pipe(as))).message).toContain("a repeat is safe");
        hold("claim-2");
        expect((yield* release.pipe(as)).outcome).toBe("released");
        expect(company.holder("T1")).toBe("other");
        const writes = company.writes();
        expect(writes.map((call) => call.name)).toEqual(Array(3).fill("tasks_release_delegated"));
        expect(writes[0]!.args).toMatchObject({ taskId: "T1", ...delegatedRelease });
        expect(new Set(writes.map((call) => call.args.idempotencyKey)).size).toBe(1);
        expect(
          offeredToThread("fixture_tasks_release_delegated", {
            prefix: "fixture_",
            owns: ["tasks"],
          }),
        ).toBe(false);
      }),
    ),
  );

  it.live("refuses delegated release even with the relay grant", () =>
    run(
      "provider-holder",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-holder");
        company.state.cards[0]!.lease = {
          holder: { id: "other", login: "other" },
          state: "active",
        };
        for (const [grants, advertised] of [
          [["leases.releaseOthers"], undefined],
          [["relay.admin"], ["leases.releaseOthers"]],
          [[], ["leases.releaseOthers"]],
          [["leases.releaseOthers"], ["leases.releaseOthers"]],
        ] as const) {
          const enrolment = enrolledAs("member-a", grants, advertised);
          expect(
            yield* rpc.check("r1").pipe(Effect.provideService(BanneretEnrolment, enrolment)),
          ).toMatchObject({ actions: { release: false } });
          expect(
            yield* Effect.flip(
              rpc.release("r1").pipe(Effect.provideService(BanneretEnrolment, enrolment)),
            ),
          ).toMatchObject({
            reason: "refused",
            detail: "You do not have permission to release this claim.",
          });
        }
        expect(company.writes()).toHaveLength(0);
        expect(company.holder("T1")).toBe("other");
      }),
    ),
  );

  it.live("writes nothing for a task the source does not show the person", () =>
    run(
      "provider-hidden",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-hidden");
        expect(yield* rpc.check("r9")).toMatchObject({
          availability: "no-permission",
          detail: "Example gateway does not show you this task, so take and release are off.",
          actions: { take: false, release: false },
        });
        expect((yield* Effect.flip(rpc.take("r9"))).message).toContain("does not show you");
        // A task that is not on this person's board is not looked for at the source at all.
        expect((yield* Effect.flip(rpc.take("somebody-elses"))).message).toBe(
          "This task from Example gateway is not on your board here.",
        );
        // The source's id under another reference is not the board's task.
        company.state.cards[0]!.task.ref.url = "https://jira.example.test/browse/OTHER";
        expect((yield* Effect.flip(rpc.take("r1"))).message).toContain("does not show you");
        expect(company.writes()).toEqual([]);
      }),
    ),
  );

  it.live("refuses a project card selection before any call, so it cannot claim another task", () =>
    run(
      "provider-card",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-card");
        const calls = company.state.calls.length;
        // Card B is selected while the task ID names task A (r1), which the source does show.
        const cardB = { projectBoard: { boardId: "delivery", itemId: "item_b" } };
        const take = rpcHandlers[TASK_LEASE_WS_METHODS.take]({ ...input("r1"), ...cardB });
        const release = rpcHandlers[TASK_LEASE_WS_METHODS.release]({
          ...releaseOf("r1"),
          ...cardB,
        });
        for (const write of [take, release])
          expect(yield* Effect.flip(write)).toMatchObject({
            reason: "refused",
            detail: expect.stringContaining("Project board cards are not taken or released here"),
          });
        expect(company.state.calls).toHaveLength(calls);
        expect(company.writes()).toEqual([]);
      }),
    ),
  );

  it.live("says why take and release are off, naming the source", () =>
    run(
      "provider-off",
      Effect.gen(function* () {
        const { company, t, signIn } = yield* setUp("provider-off");
        company.state.offers = company.state.offers.filter((name) => name !== "tasks_release");
        expect(yield* rpc.check("r1")).toMatchObject({
          availability: "unsupported",
          detail: "Example gateway is unavailable. It does not offer fixture_tasks_release.",
        });
        yield* applyCredential(ORIGIN, "fixture-gw", { type: "signed_out" });
        expect(yield* rpc.check("r1")).toMatchObject({
          availability: "signed-out",
          detail:
            "Sign in to Example gateway on this machine, under Settings, Chat, Company servers.",
        });
        expect((yield* Effect.flip(rpc.take("r1"))).message).toContain(
          "Sign in to Example gateway",
        );
        expect(company.writes()).toEqual([]);
        yield* signIn("member-a-token");

        // A relay that does not leave claims to the source gets no claim from the Hub.
        yield* t.publish({
          tasks: {
            owner: "external",
            source: "fixture-gw",
            title: "Example gateway",
            prefix: "fixture_",
            leases: "unsupported",
          },
        });
        expect((yield* Effect.flip(rpc.take("r1"))).message).toContain(
          "the relay does not leave claims to it",
        );
        yield* t.publish({ tasks: { owner: "off" } });
        expect((yield* Effect.flip(rpc.take("r1"))).message).toBe(
          "Tasks are turned off at this company.",
        );
        expect(company.writes()).toEqual([]);
      }),
    ),
  );

  it.live("keeps take and release when only another capability lacks a tool", () =>
    run(
      "provider-partial",
      Effect.gen(function* () {
        const { company, t } = yield* setUp("provider-partial");
        // Mixed case in the capability part, and a change-request source without `changes_approvers`.
        company.state.offers = [
          ...company.state.offers.map((name) => name.replace(/^tasks_/, "Tasks_")),
          ...REQUIRED.changes.filter((name) => name !== "changes_approvers"),
        ];
        yield* t.publish(
          { tasks: external("fixture-gw"), changes: external("fixture-gw") },
          { ...t.source, provides: [...t.source.provides, "changes"] },
        );
        expect(yield* rpc.check("r1")).toMatchObject({ availability: "available" });
        expect(yield* rpc.take("r1")).toMatchObject({ outcome: "taken" });
        expect(yield* rpc.release("r1")).toMatchObject({ outcome: "released" });
        expect(company.writes().map((call) => call.name)).toEqual(["tasks_claim", "tasks_release"]);
      }),
    ),
  );

  it.live("retries a silent claim with the same key, so it never claims twice", () =>
    run(
      "provider-retry",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-retry");
        const limit = SOURCE_TIMEOUTS.exchangeMs;
        yield* Effect.acquireRelease(
          Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = 300)),
          () => Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = limit)),
        );
        company.state.silent = 1;
        expect((yield* rpc.take("r1")).outcome).toBe("taken");
        expect(company.writes()).toHaveLength(2);
        expect(company.writes()[1]!.args.idempotencyKey).toBe(
          company.writes()[0]!.args.idempotencyKey,
        );
        expect(company.state.claimsApplied).toBe(1);

        // Silent twice: the Hub says so, and the same press later still carries the same key.
        company.state.silent = 2;
        expect((yield* Effect.flip(rpc.take("r2"))).message).toBe(
          "Example gateway did not answer. Your claim may have gone through. Try again: a repeat is safe.",
        );
        expect((yield* rpc.take("r2")).outcome).toBe("taken");
        const keys = company
          .writes()
          .slice(2)
          .map((c) => c.args.idempotencyKey);
        expect(keys).toHaveLength(3);
        expect(new Set(keys).size).toBe(1);
        expect(company.state.claimsApplied).toBe(2);

        // A new change after a definite answer has a new key.
        company.state.silent = 1;
        expect((yield* rpc.release("r2")).outcome).toBe("released");
        const [first, second] = company.writes().slice(-2);
        expect(second!.args.idempotencyKey).toBe(first!.args.idempotencyKey);
        expect(keys).not.toContain(first!.args.idempotencyKey);
      }),
    ),
  );

  it.live("refuses a second change to a task while one is running", () =>
    run(
      "provider-busy",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-busy");
        const [one, two] = yield* Effect.all(
          [Effect.result(rpc.take("r1")), Effect.result(rpc.take("r1"))],
          { concurrency: 2 },
        );
        expect([one._tag, two._tag].toSorted()).toEqual(["Failure", "Success"]);
        expect(company.writes()).toHaveLength(1);
      }),
    ),
  );

  // Saved by the release before this one: its tasks owner has no `leases` word.
  it.live("takes with the owners file the previous release saved", () =>
    run(
      "provider-old-file",
      Effect.gen(function* () {
        const { company } = yield* setUp("provider-old-file");
        const fs = yield* FileSystem.FileSystem;
        const file = `${(yield* ServerConfig).stateDir}/banneret/capability-owners/${relayHash(ORIGIN)}.json`;
        yield* fs.writeFileString(
          file,
          `{"key":"https://relay.example.test m_1","owners":{"tasks":{"owner":"external","source":"fixture-gw","title":"Example gateway","prefix":"fixture_"}},"sources":[{"id":"fixture-gw","title":"Example gateway","url":"${company.url}","prefix":"fixture_","provides":["tasks"],"auth":"bearer_per_person"}]}`,
        );
        expect((yield* rpc.take("r1")).outcome).toBe("taken");
      }),
    ),
  );

  it.live("keeps Banneret's own leases when Banneret owns tasks", () =>
    run(
      "provider-banneret",
      Effect.gen(function* () {
        const { t } = yield* setUp("provider-banneret");
        yield* t.publish({});
        expect(yield* ProviderLeases.externalTasks(ORIGIN)).toBeNull();
      }),
    ),
  );
});

describe("linking a thread to the task its agent claimed", () => {
  const approveNext = Effect.gen(function* () {
    const approvals = yield* approvalMachine(environmentId);
    const row = yield* nextApproval(approvals);
    yield* approvals.decide(row.id, "once", "Member A", "");
  });

  it.live("shares one approved claim and reference between a combined tracker and the Hub", () =>
    run(
      "combined-provider",
      Effect.gen(function* () {
        const { t, links, company, signIn } = yield* setUp("combined-provider");
        const url = company.state.cards[0]!.task.ref.url;
        yield* writeSavedOwnership(ORIGIN, {
          key: ORIGIN + " m_1",
          memberId: "member-a",
          owners: { tasks: external(t.source.id) },
          sources: [{ ...t.source, provides: ["tasks"] }],
          workspacePlugins: [
            {
              id: "tracker",
              title: "Shared tracker",
              view: { url },
              mcp: { sourceId: t.source.id, contractVersion: 1 },
            },
          ],
        });
        yield* signIn("member-a-token");
        yield* t.issue;
        expect(yield* t.names).toContain("fixture_tasks_claim");
        expect(company.writes()).toHaveLength(0);
        const attempt = yield* t
          .call("fixture_tasks_claim", { taskId: "T1", idempotencyKey: "combined-1" })
          .pipe(Effect.forkChild);
        yield* approveNext;
        expect((yield* Fiber.join(attempt)).text).toContain("claimed");
        expect(links).toMatchObject([{ key: "PLAT-1", url, source: "agent" }]);
        expect(yield* rpc.check("r1")).toMatchObject({ lease: { holder: "member-a" } });
        expect(company.state.cards[0]!.lease).toMatchObject({ holder: { login: "member-a" } });
        expect(company.state.claimsApplied).toBe(1);
        expect(company.writes()).toHaveLength(1);
      }),
      "named",
    ).pipe(withCompanyPolicy),
  );

  it.live("cancels the remote write when a work edit revokes authority during task lookup", () =>
    run(
      "provider-revoked-during-lookup",
      Effect.gen(function* () {
        const { company, threadId } = yield* setUp("provider-revoked-during-lookup");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");
        const owner = yield* ProviderLeases.externalTasks(ORIGIN);
        if (!owner || "off" in owner) return yield* Effect.die("Expected a company task source.");
        const sql = yield* SqlClient.SqlClient;
        const runId = RunId.make("active");
        yield* sql`INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (${threadId}, 'project', 'Work', 'codex', 'full-access', 'default', 'now', 'now', '{}')`;
        yield* recordTestPersonAuthority(threadId, runId);
        const initial = yield* currentWorkAuthority(threadId, runId);
        expect(initial?.personVerified).toBe(true);
        const guard = Effect.gen(function* () {
          const authority = yield* currentWorkAuthority(threadId, runId).pipe(Effect.orDie);
          if (!authority?.personVerified || authority.revision !== initial?.revision)
            return yield* new TaskLeaseError({
              reason: "refused",
              detail: "Work authority changed.",
            });
        });
        let reading!: () => void;
        let release!: () => void;
        const read = new Promise<void>((resolve) => {
          reading = resolve;
        });
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        company.state.beforeRead = () => {
          reading();
          return released;
        };
        const attempt = yield* ProviderLeases.callTaskWrite(
          ORIGIN,
          owner.source,
          threadId,
          "tasks_claim",
          { taskId: "T1" },
          guard,
        ).pipe(Effect.result, Effect.forkChild);
        yield* Effect.promise(() => read);
        yield* sql`UPDATE orchestration_v2_projection_threads
          SET payload_json = json_set(payload_json, '$.worktreePath', '/other-worktree')
          WHERE thread_id = ${threadId}`;
        release();
        expect(yield* Fiber.join(attempt)).toMatchObject({
          _tag: "Failure",
          failure: { reason: "refused", detail: "Work authority changed." },
        });
        expect(company.writes()).toHaveLength(0);
        yield* requireNoThreadLease(threadId);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ).pipe(withCompanyPolicy),
  );

  it.live("reports an accepted raw claim as unconfirmed when the read-back times out", () =>
    run(
      "provider-claim-read-timeout",
      Effect.gen(function* () {
        const { company, threadId } = yield* setUp("provider-claim-read-timeout");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");
        const owner = yield* ProviderLeases.externalTasks(ORIGIN);
        if (!owner || "off" in owner) return yield* Effect.die("Expected a company task source.");
        const limit = SOURCE_TIMEOUTS.exchangeMs;
        yield* Effect.acquireRelease(
          Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = 300)),
          () => Effect.sync(() => (SOURCE_TIMEOUTS.exchangeMs = limit)),
        );
        company.state.afterClaim = () => {
          company.state.silentReads = 1;
          company.state.afterClaim = undefined;
        };
        const claim = (idempotencyKey?: string) =>
          ProviderLeases.callTaskWrite(ORIGIN, owner.source, threadId, "tasks_claim", {
            taskId: "T1",
            idempotencyKey,
          });

        const answer = yield* claim();
        expect(answer).toMatchObject({
          status: "unconfirmed",
          retryable: true,
          detail: expect.stringContaining("Claim sent, not yet confirmed."),
          idempotencyKey: company.writes()[0]!.args.idempotencyKey,
        });
        const sandboxRequired = {
          ...enrolledAs("member-a"),
          relay: () =>
            Effect.succeed(
              sandboxPolicyFixture({
                sandboxes: { required: "on" },
              }) as unknown as RelayEnrolment,
            ),
        };
        const refused = yield* Effect.flip(
          claim(answer.idempotencyKey).pipe(
            Effect.provideService(BanneretEnrolment, sandboxRequired),
          ),
        );
        expect(refused.detail).toContain("pool.sandboxes.required");
        expect(company.writes()).toHaveLength(1);
        expect(yield* claim(answer.idempotencyKey)).toEqual({
          status: "claimed",
        });
        expect(company.state.claimsApplied).toBe(1);
      }),
    ).pipe(withCompanyPolicy),
  );

  it.live("drops the thread's hold when a claimed answer reads back as someone else's", () =>
    run(
      "provider-claim-read-conflict",
      Effect.gen(function* () {
        const { company, threadId } = yield* setUp("provider-claim-read-conflict");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");
        const owner = yield* ProviderLeases.externalTasks(ORIGIN);
        if (!owner || "off" in owner) return yield* Effect.die("Expected a company task source.");
        company.state.afterClaim = () => {
          company.state.cards[0]!.lease = {
            holder: { id: "second-member", login: "second-member" },
            state: "active",
          };
        };
        expect(
          yield* ProviderLeases.callTaskWrite(ORIGIN, owner.source, threadId, "tasks_claim", {
            taskId: "T1",
          }),
        ).toEqual({ status: "conflict" });
        yield* requireNoThreadLease(threadId);
      }),
    ).pipe(withCompanyPolicy),
  );

  it.live.each([true, false])(
    "follows the source's own claim and release answers with workspace approvals %s",
    (approvalsEnabled) =>
      run(
        "provider-link",
        Effect.gen(function* () {
          const mine: ThreadIssueLink = {
            tracker: "fixture-jira" as never,
            host: "jira.example.test",
            scope: "PLAT",
            key: "PLAT-7",
            projectId: "project:mcp-test" as never,
            url: "https://jira.example.test/browse/PLAT-7",
            source: "manual",
            linkedAt: "2026-11-20T09:00:00.000Z",
            displayKey: "PLAT-7",
            title: "Linked by the person",
          };
          const { company, t, links, threadId } = yield* setUp("provider-link", [mine]);
          // A source that calls its claim a read still goes through approval.
          company.state.readOnlyClaim = true;
          const keys = () => links.map((link) => link.key);
          const call = (tool: string, args: object) =>
            Effect.gen(function* () {
              const request = t.call("fixture_" + tool, args);
              if (!approvalsEnabled || tool === "tasks_read") return (yield* request).text;
              const held = yield* request.pipe(Effect.forkChild);
              yield* approveNext;
              return (yield* Fiber.join(held)).text;
            });
          const release = (taskId: string) =>
            call("tasks_release", { taskId, reason: "done", freeToContinue: false });

          // A read whose answer talks about a claim links nothing.
          company.state.cards[0]!.task.title = "claimed T1 {status: claimed}";
          yield* call("tasks_read", { taskId: "T1" });
          expect(keys()).toEqual(["PLAT-7"]);
          company.state.cards[0]!.task.title = "Task PLAT-1";

          expect(yield* call("tasks_claim", { taskId: "T1" })).not.toContain("did not link");
          expect(keys()).toEqual(["PLAT-7", "PLAT-1"]);
          // From the source's own reading, and joined to the board for the work ring.
          expect(links[1]).toMatchObject({
            tracker: "fixture-jira",
            host: "jira.example.test",
            title: "Task PLAT-1",
            url: "https://jira.example.test/browse/PLAT-1",
            source: "agent",
          });
          expect(taskIdForLinks([{ id: "r1", ...refOf("PLAT-1") }], [links[1]!])).toBe("r1");

          yield* call("tasks_claim", { taskId: "T2" });
          expect(keys()).toEqual(["PLAT-7", "PLAT-2"]);
          yield* release("T1");
          expect(keys()).toEqual(["PLAT-7", "PLAT-2"]);
          // Someone else's claim: a conflict links nothing.
          company.state.cards[0]!.lease = {
            holder: { id: "second-member", login: "second-member" },
            state: "active",
          };
          yield* call("tasks_claim", { taskId: "T1" });
          expect(keys()).toEqual(["PLAT-7", "PLAT-2"]);
          yield* call("tasks_claim", { taskId: "missing" });
          expect(keys()).toEqual(["PLAT-7", "PLAT-2"]);
          yield* release("T2");
          expect(keys()).toEqual(["PLAT-7"]);

          // Releases and a lost claim left nothing that would hold the thread in its workspace.
          yield* requireNoThreadLease(threadId);
          // A reference a thread cannot keep is said in the tool's own answer.
          company.state.cards[1]!.task.ref.url = "jira:PLAT-2";
          expect(yield* call("tasks_claim", { taskId: "T2" })).toContain(
            "Banneret Hub did not link this chat to the Example gateway task",
          );
          expect(keys()).toEqual(["PLAT-7"]);
          // Without the link the claim still holds the thread: a workspace move waits for release.
          expect(yield* Effect.flip(requireNoThreadLease(threadId))).toHaveProperty(
            "message",
            "Release the task first",
          );
          yield* release("T2");
          yield* requireNoThreadLease(threadId);
        }),
        "named",
      ).pipe(
        Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
          approvalsEnabled && threadId === "provider-link"
            ? {
                approvals: listAsks("fixture_tasks_claim", "fixture_tasks_release"),
                deviceConfirmation: true,
              }
            : undefined,
        ),
      ),
  );

  it("moves the link only as the state table says, from the saved links alone", () => {
    const link = (key: string, source: "agent" | "manual" = "agent") =>
      ({
        ...linkFor(cardOf(key, key))!.key,
        source,
      }) as ThreadIssueLink;
    const a = linkFor(cardOf("A", "A"))!.key;
    const b = linkFor(cardOf("B", "B"))!.key;
    const rows = [
      // [saved links, answer, task, unlinked keys, links the task]
      [[], "claimed", a, [], true],
      [[link("A")], "claimed", a, [], false],
      [[link("A")], "claimed", b, ["A"], true],
      [[link("A")], "released", a, ["A"], false],
      [[link("A")], "released", b, [], false],
      [[link("A")], "conflict", b, [], false],
      [[link("A")], "not_holder", a, [], false],
      [[], undefined, a, [], false],
      // A person's own link is never moved, even to the task being released.
      [[link("A", "manual")], "claimed", b, [], true],
      [[link("A", "manual")], "released", a, [], false],
    ] as const;
    for (const [saved, status, task, unlinked, links] of rows) {
      const change = transition(saved, { status, task });
      expect([change.unlink.map((one) => one.key), change.link]).toEqual([unlinked, links]);
    }
  });
});

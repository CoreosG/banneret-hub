import projectBoard from "../../../../../docs/banneret/relay-v1/examples/snapshot-project-board.json" with { type: "json" };
import * as FeatureSettings from "../Features.ts";
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off globalJsonInEffect:off globalTimersInEffect:off globalFetch:off globalFetchInEffect:off - a real HTTP relay (the fake) behind a recording forwarder.
import * as NodeOS from "node:os";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { FakeRelay } from "@t3tools/banneret-relay-fake";
import {
  allBoardCards,
  BANNERET_RELAY_FEED_WS_METHODS,
  type BanneretFeedState,
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TaskLeaseError,
  TASK_LEASE_WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { checkTask, LeaseService, rpcHandlers } from "../lease/LeaseService.ts";
import {
  addCommentAt,
  enrolledAs,
  leases,
  newTracker,
  SHIPPED_WORKFLOW,
} from "../lease/leaseTracker.testkit.ts";
import { Trackers, type TrackerProjects } from "../trackers.ts";
import * as Workspaces from "../Workspaces.ts";
import * as Enrolment from "./Enrolment.ts";
import * as Facts from "./Facts.ts";
import * as RelayFeed from "./RelayFeed.ts";
import { focus, type Forwarder, withFake } from "./relayHarness.testkit.ts";
import {
  boardHeadKeys,
  boardTaskRef,
  liveTaskActivity,
  reshapeBoard,
  reshapeBoards,
  reshapeFeedPage,
  reshapeMap,
  reshapeTask,
  machinesByOwner,
  taskIdForLinks,
} from "./Snapshot.ts";

const ENVIRONMENT = "env-board-1";
const CURSOR_INSTANCE = ProviderInstanceId.make("cursor");
const EPOCH = Date.parse("2026-11-26T10:00:00Z");
const at = (ms: number) => DateTime.makeUnsafe(ms);

interface World {
  threads: Facts.FactsThread[];
  reads: number;
}

const PROJECT: Facts.FactsProject = {
  id: ProjectId.make("project-example-app"),
  workspaceRoot: `${NodeOS.homedir()}/src/example-app`,
  repositoryIdentity: {
    canonicalKey: "github.com/example-org/example-app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:example-org/example-app.git",
    },
    rootPath: `${NodeOS.homedir()}/src/example-app`,
    displayName: "example-org/example-app",
  },
};

const thread = (id: string, overrides: Partial<Facts.FactsThread> = {}): Facts.FactsThread => ({
  id: ThreadId.make(id),
  projectId: PROJECT.id,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
  branch: "work/unrelated-name",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
  status: "running",
  activityRunStatus: "running",
  pendingRuntimeRequest: null,
  latestRunId: RunId.make(`run-${id}`),
  latestRunStartedAt: at(EPOCH - 60_000),
  lastErrorClass: null,
  createdAt: at(EPOCH - 120_000),
  updatedAt: at(EPOCH),
  settledAt: null,
  settledOverride: null,
  archivedAt: null,
  deletedAt: null,
  ...overrides,
});

/** A thread linked to issue `key` of example-org/example-app, as upstream's issue panel links it. */
const linkedTo = (key: string): Pick<Facts.FactsThread, "issues"> => ({
  issues: [
    {
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "Example-Org/example-app",
      key,
      projectId: PROJECT.id,
      url: `https://github.com/example-org/example-app/issues/${key}`,
      source: "manual",
      linkedAt: "2026-11-26T09:00:00.000Z",
      displayKey: `#${key}`,
      title: "Linked issue",
    },
  ],
});

const hubLayer = (
  baseDir: string,
  world: World,
  timing: { readonly healthIntervalMs: number; readonly snapshotPollMs: number },
) =>
  RelayFeed.layerWith({
    retryMs: 30,
    maxRetryMs: 200,
    idleMs: 5000,
    connectMs: 2000,
    snapshotPollMs: timing.snapshotPollMs,
  }).pipe(
    Layer.provideMerge(FeatureSettings.layer),
    Layer.provideMerge(
      Enrolment.layerWith({
        pollFloorMs: 20,
        healthIntervalMs: timing.healthIntervalMs,
        maxBackoffMs: 100,
        counterSaveMs: 0,
      }),
    ),
    Layer.provideMerge(
      Layer.unwrap(
        Effect.gen(function* () {
          const context = yield* Effect.context<
            ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
          >();
          return Facts.layerFromInputs({
            environmentId: ENVIRONMENT,
            workspaces: Workspaces.list().pipe(
              Effect.map((list) => list.workspaces),
              Effect.provideContext(context),
            ),
            projects: Effect.succeed([PROJECT]),
            // Each heartbeat reports a newer lastSeenAt, so the work file changes every time, as live.
            threads: () =>
              Effect.sync(() => {
                world.reads += 1;
                return world.threads.map((entry) => ({
                  ...entry,
                  updatedAt: at(EPOCH + world.reads * 1000),
                }));
              }),
            providers: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                driver: ProviderDriverKind.make("claudeAgent"),
                version: "2.1.0",
                auth: { status: "authenticated" },
              },
              {
                instanceId: CURSOR_INSTANCE,
                driver: ProviderDriverKind.make("cursor"),
                version: null,
                auth: { status: "authenticated" },
              },
            ]),
            policyFingerprint: Effect.succeed(null),
          });
        }),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSecretStore.layer,
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make(ENVIRONMENT)),
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const onFreshHub =
  (world: World, timing = { healthIntervalMs: 150, snapshotPollMs: 100 }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "banneret-board-" }));
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.flatMap((baseDir) => Effect.provide(effect, hubLayer(baseDir, world, timing))),
    );

const control = (fake: FakeRelay, path: string, body: unknown) =>
  Effect.promise(async () => {
    const response = await fetch(`${fake.url}/conformance/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as Record<string, unknown>;
  });

/** The feed of the relay under test (the one `withFake` started last). */
const focusedFeed = Effect.map(RelayFeed.BanneretRelayFeed, (service) => ({
  today: (since?: string) => service.today(focus.origin, since),
  needs: (cursor: string | undefined) => service.needs(focus.origin, cursor),
  feedPage: (cursor: string) => service.feedPage(focus.origin, cursor),
  graveyardPage: (cursor: string) => service.graveyardPage(focus.origin, cursor),
  task: (taskId: string) => service.task(focus.origin, taskId),
  events: Stream.suspend(() => service.events(focus.origin)),
}));

const join = (fake: FakeRelay, relay: Forwarder) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    const view = yield* enrolment.start({
      origin: relay.origin,
      label: "Ada laptop",
      kind: "laptop",
    });
    fake.approve(view.confirmCode!, { login: "ada-example", role: "founder" });
    for (;;) {
      const changed = yield* enrolment.nextChange;
      const current = yield* enrolment.status(focus.origin);
      if (current.state === "configured") return current;
      yield* changed;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: 5000,
      orElse: () => Effect.die(new Error("timed out joining")),
    }),
  );

/** Puts the project in the relay's Enterprise workspace, so its threads are reported. */
const assignProject = (workspaceId: string) =>
  Effect.gen(function* () {
    const enterprise = (yield* Workspaces.list()).workspaces.find(
      (workspace) => workspace.id === workspaceId,
    )!;
    yield* Workspaces.put({
      workspaces: [
        {
          ...enterprise,
          projectKeys: [
            `repo:${PROJECT.repositoryIdentity!.canonicalKey}`,
            Facts.projectPathKey(ENVIRONMENT, PROJECT.workspaceRoot),
          ],
          updatedAt: "2100-01-01T00:00:00.000Z",
        },
      ],
    });
  });

/** Every feed state the server publishes, and a way to wait for one. */
const subscribe = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<BanneretFeedState>();
  const feed = yield* focusedFeed;
  yield* feed.events.pipe(
    Stream.runForEach((event) => Queue.offer(queue, event)),
    Effect.forkScoped,
  );
  const next = (predicate: (event: BanneretFeedState) => boolean, label: string) =>
    Effect.gen(function* () {
      for (;;) {
        const event = yield* Queue.take(queue);
        if (predicate(event)) return event;
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: 5000,
        orElse: () => Effect.die(new Error(`timed out waiting for ${label}`)),
      }),
    );
  /** Drops what arrived so far; `count` then says how many states arrived since. */
  const reset = Queue.clear(queue);
  const count = Queue.size(queue);
  return { next, reset, count };
});

const leaseOf = (event: BanneretFeedState, taskId: string) =>
  allBoardCards(event.board?.value).find((card) => card.task.id === taskId)?.lease?.state;

/** Waits until `done` holds, rechecking at each enrolment change (every signed call is one). */
const untilEnrolment = (done: () => boolean, label: string) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    for (;;) {
      const changed = yield* enrolment.nextChange;
      if (done()) return;
      yield* changed;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: 5000,
      orElse: () => Effect.die(new Error(`timed out waiting for ${label}`)),
    }),
  );

const isHead = (url: string) => url === "/relay/v1/snapshot/head";
const isFile = (url: string) => url.startsWith("/relay/v1/snapshot/files/");

const SEED = {
  tasks: [
    { id: "t_free", title: "Rate limits" },
    { id: "t_active", title: "Guild invites", holder: "bo-example", column: "taken" },
    { id: "t_stale", title: "Profile blocks", holder: "cy-example", column: "taken" },
    { id: "t_expired", title: "Search", holder: "di-example", column: "taken" },
  ],
};

describe("BanneretRelayFeed board from the snapshot", () => {
  it.live("keeps the lease when the project status write fails and retries the same change", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const joined = yield* join(fake, relay);
        const login = joined.me!.login;
        const tracker = newTracker({ viewer: login });
        const service = yield* leases(tracker, enrolledAs(login));
        let allowStatus = false;
        let allowConversion = false;
        const writes: Array<Parameters<TrackerProjects["status"]>[0]> = [];
        const conversions: Array<Parameters<TrackerProjects["convert"]>[0]> = [];
        const projects: TrackerProjects = {
          convert: (input) =>
            Effect.suspend(() => {
              conversions.push(input);
              return allowConversion
                ? Effect.succeed("7")
                : Effect.fail(
                    new TaskLeaseError({
                      reason: "failed",
                      detail: "The login cannot create an issue.",
                    }),
                  );
            }),
          status: (input) =>
            Effect.suspend(() => {
              writes.push(input);
              return allowStatus
                ? Effect.void
                : Effect.fail(
                    new TaskLeaseError({
                      reason: "failed",
                      detail: "The login cannot update the project.",
                    }),
                  );
            }),
        };
        yield* control(fake, "/board/seed", {
          boards: [
            { id: "delivery", mode: "status", project: projectBoard.project, viewers: [login] },
          ],
          tasks: [{ id: "draft", projectItem: projectBoard.cards[0]!.projectItem }],
        });
        const command = {
          relayOrigin: relay.origin,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "example-org/example-app",
          key: "1",
          projectBoard: {
            boardId: "delivery",
            itemId: "item_shortcut",
            draftRepository: "example-org/example-app",
          },
        };
        const take = service.take(command, true);
        yield* Effect.gen(function* () {
          const denied = yield* Effect.flip(take);
          expect(denied.detail).toContain("cannot create an issue");
          expect(tracker.writes).toEqual([]);

          allowConversion = true;
          const answer = yield* take;
          expect(answer.outcome).toBe("taken");
          expect(answer.status.lease?.holder).toBe(login);
          expect(answer.projectStatusProblem?.message).toContain("Could not update");
          expect((yield* checkTask(command)).pendingProjectStatus).toMatchObject({
            change: answer.projectStatusProblem!.change,
            projectBoard: command.projectBoard,
          });
          expect(writes).toMatchObject([{ viewer: login, key: "7", option: "option_working" }]);
          expect(conversions).toMatchObject([
            { viewer: login },
            { viewer: login, resolveOnly: false },
            { viewer: login, resolveOnly: true },
          ]);

          const reopened = yield* leases(tracker, enrolledAs(login));
          expect(
            (yield* checkTask(command).pipe(Effect.provideService(LeaseService, reopened)))
              .pendingProjectStatus?.change,
          ).toEqual(answer.projectStatusProblem!.change);
          allowStatus = true;
          const retry = {
            ...command,
            retryProjectStatus: answer.projectStatusProblem!.change,
          };
          const before = [...tracker.writes];
          yield* service.take(retry, true);
          expect(conversions.at(-1)?.resolveOnly).toBe(true);
          expect(tracker.writes).toEqual(before);
          expect(writes).toHaveLength(2);
          expect((yield* checkTask({ ...command, key: "7" })).pendingProjectStatus).toBeUndefined();
          expect(
            (yield* Effect.flip(
              service.take({
                ...retry,
                retryProjectStatus: { ...retry.retryProjectStatus, at: "1900-01-01T00:00:00Z" },
              }),
            )).detail,
          ).toContain("no longer applies");
          expect(writes).toHaveLength(2);
        }).pipe(
          Effect.provideService(LeaseService, service),
          Effect.provideService(Trackers, () => ({
            tracker: "github",
            name: "GitHub",
            issues: undefined,
            pullRequests: null,
            commentEdits: undefined,
            headRef: undefined,
            projects,
          })),
        );
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        onFreshHub({ threads: [], reads: 0 }),
      ),
    ),
  );

  const SANDBOX_REQUIRED = {
    ...SHIPPED_WORKFLOW,
    pool: { sandboxes: { required: "on" as const } },
  };
  const recordingTrackers = (conversions: unknown[], statuses: unknown[]) =>
    Effect.provideService(Trackers, () => ({
      tracker: "github",
      name: "GitHub",
      issues: undefined,
      pullRequests: null,
      commentEdits: undefined,
      headRef: undefined,
      projects: {
        convert: (input) => Effect.sync(() => (conversions.push(input), "7")),
        status: (input) => Effect.sync(() => void statuses.push(input)),
      } satisfies TrackerProjects,
    }));

  it.live("refuses a sandbox take for another task before converting or writing", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const login = (yield* join(fake, relay)).me!.login;
        yield* control(fake, "/board/seed", {
          boards: [
            { id: "delivery", mode: "status", project: projectBoard.project, viewers: [login] },
          ],
          tasks: [{ id: "draft", projectItem: projectBoard.cards[0]!.projectItem }],
        });
        const command = {
          relayOrigin: relay.origin,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "example-org/example-app",
          key: "1",
          projectBoard: {
            boardId: "delivery",
            itemId: "item_shortcut",
            draftRepository: "example-org/example-app",
          },
        };
        // The booking and the incoming ref are task A's; the selected card is the draft task.
        const booking = {
          id: "b_task_a",
          taskId: "task-a",
          ref: {
            tracker: "github",
            host: "github.com",
            scope: "example-org/example-app",
            key: "1",
          },
        };
        for (const named of [{ taskId: "task-a" }, {}]) {
          const tracker = newTracker({ viewer: login });
          const service = yield* leases(tracker, enrolledAs(login), 0, SANDBOX_REQUIRED, booking);
          const conversions: unknown[] = [];
          const statuses: unknown[] = [];
          const failure = yield* Effect.flip(
            service.take({ ...command, ...named }, true, booking.id),
          ).pipe(recordingTrackers(conversions, statuses));
          expect(failure.reason).toBe("refused");
          expect(conversions).toEqual([]);
          expect(statuses).toEqual([]);
          expect(tracker.writes).toEqual([]);
          expect(tracker.comments).toEqual([]);
        }
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        onFreshHub({ threads: [], reads: 0 }),
      ),
    ),
  );

  it.live("finishes a sandbox claim on a project issue only with its own booking", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const login = (yield* join(fake, relay)).me!.login;
        yield* control(fake, "/board/seed", {
          boards: [
            { id: "delivery", mode: "status", project: projectBoard.project, viewers: [login] },
          ],
          tasks: [
            {
              id: "issue",
              repository: "example-org/example-app",
              projectItem: { id: "item_issue", status: "ready" },
            },
          ],
        });
        const command = {
          relayOrigin: relay.origin,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "example-org/example-app",
          key: "1",
          projectBoard: { boardId: "delivery", itemId: "item_issue" },
        };
        const ref = {
          tracker: "github",
          host: "github.com",
          scope: "example-org/example-app",
          key: "1",
        };
        const finishWith = (taskId: string) =>
          Effect.gen(function* () {
            const tracker = newTracker({ viewer: login });
            addCommentAt(
              tracker,
              login,
              `claim: ${login}/sandbox-${Enrolment.relayHash("b_1")}`,
              (yield* Clock.currentTimeMillis) - 30_000,
            );
            const service = yield* leases(tracker, enrolledAs(login), 0, SANDBOX_REQUIRED, {
              id: "b_1",
              taskId,
              ref,
            });
            const statuses: unknown[] = [];
            const answer = yield* Effect.result(
              service.finish(command).pipe(recordingTrackers([], statuses)),
            );
            return { answer, tracker, statuses };
          });

        const other = yield* finishWith("other-task");
        expect(other.answer).toMatchObject({
          _tag: "Failure",
          failure: {
            reason: "refused",
            detail: expect.stringContaining("pool.sandboxes.required"),
          },
        });
        expect(other.tracker.writes).toEqual([]);
        expect(other.statuses).toEqual([]);

        const own = yield* finishWith("issue");
        expect(own.answer).toMatchObject({ _tag: "Success", success: { outcome: "taken" } });
        expect(own.tracker.writes.length).toBeGreaterThan(0);
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        onFreshHub({ threads: [], reads: 0 }),
      ),
    ),
  );

  it.live.each(["local", "remote", "remote with read failure"] as const)(
    "reconciles a slow mapped take after a %s release",
    (location) =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const joined = yield* join(fake, relay);
          const login = joined.me!.login;
          const tracker = newTracker({ viewer: login });
          const service = yield* leases(tracker, enrolledAs(login));
          yield* control(fake, "/board/seed", {
            boards: [
              { id: "delivery", mode: "status", project: projectBoard.project, viewers: [login] },
            ],
            tasks: [
              {
                id: "issue",
                repository: "example-org/example-app",
                projectItem: { id: "item_issue", status: "ready" },
              },
            ],
          });
          const working = yield* Deferred.make<void>();
          const unblock = yield* Deferred.make<void>();
          const options: string[] = [];
          const projects: TrackerProjects = {
            convert: () => Effect.die("existing issue"),
            status: ({ option }) =>
              Effect.gen(function* () {
                if (option === "option_working") {
                  yield* Deferred.succeed(working, undefined);
                  yield* Deferred.await(unblock);
                }
                options.push(option);
                if (option === "option_working" && location === "remote with read failure")
                  tracker.failDetails = 1;
              }),
          };
          const command = {
            relayOrigin: relay.origin,
            tracker: IssueTrackerKind.make("github"),
            host: "github.com",
            scope: "example-org/example-app",
            key: "1",
            projectBoard: { boardId: "delivery", itemId: "item_issue" },
          };
          const release = { ...command, reason: "done", freeToContinue: true };
          yield* Effect.gen(function* () {
            const taking = yield* Effect.forkChild(service.take(command, true));
            yield* Deferred.await(working);
            if (location !== "local") {
              const otherMachine = yield* leases(tracker, enrolledAs(login));
              const { projectBoard: _project, ...remoteRelease } = release;
              expect((yield* otherMachine.release(remoteRelease)).outcome).toBe("released");
              yield* Deferred.succeed(unblock, undefined);
            } else {
              const releasing = yield* Effect.forkChild(service.release(release));
              yield* Effect.yieldNow;
              expect((yield* service.check(command)).lease?.holder).toBe(login);
              yield* Deferred.succeed(unblock, undefined);
              expect((yield* Fiber.join(releasing)).outcome).toBe("released");
            }
            yield* Fiber.join(taking);
            if (location === "remote with read failure") {
              expect(options).toEqual(["option_working"]);
              const reloaded = yield* leases(tracker, enrolledAs(login));
              const status = yield* reloaded.check(command);
              expect(status.lease).toBeNull();
              expect(status.pendingProjectStatus?.change).toMatchObject({
                action: "release",
                optionId: "option_ready",
              });
              const problems = rpcHandlers[TASK_LEASE_WS_METHODS.projectProblems]({
                relayOrigin: relay.origin,
              }).pipe(Effect.provideService(LeaseService, reloaded));
              expect(yield* problems).toEqual([status.pendingProjectStatus]);
              const leaseWrites = [...tracker.writes];
              yield* reloaded.take({
                ...command,
                retryProjectStatus: status.pendingProjectStatus!.change,
              });
              expect(tracker.writes).toEqual(leaseWrites);
              expect((yield* reloaded.check(command)).pendingProjectStatus).toBeUndefined();
              expect(yield* problems).toEqual([]);
            }
            expect(options).toEqual(["option_working", "option_ready"]);
            expect((yield* service.check(command)).lease).toBeNull();
            expect((yield* service.finish(command)).outcome).toBe("released");
            expect(options.at(-1)).toBe("option_ready");
            expect(options).toHaveLength(3);
          }).pipe(
            Effect.provideService(LeaseService, service),
            Effect.provideService(Trackers, () => ({
              tracker: "github",
              name: "GitHub",
              issues: undefined,
              pullRequests: null,
              commentEdits: undefined,
              headRef: undefined,
              projects,
            })),
          );
        }).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
          onFreshHub({ threads: [], reads: 0 }),
        ),
      ),
  );

  it.live("admits a Take that lands during a release-status retry before writing its status", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const login = (yield* join(fake, relay)).me!.login;
        const tracker = newTracker({ viewer: login });
        yield* control(fake, "/board/seed", {
          boards: [
            { id: "delivery", mode: "status", project: projectBoard.project, viewers: [login] },
          ],
          tasks: [
            {
              id: "issue",
              repository: "example-org/example-app",
              projectItem: { id: "item_issue", status: "ready" },
            },
          ],
        });
        let mode: "fail" | "block" = "fail";
        const writing = yield* Deferred.make<void>();
        const unblock = yield* Deferred.make<void>();
        const options: string[] = [];
        const projects: TrackerProjects = {
          convert: () => Effect.die("existing issue"),
          status: ({ option }) =>
            Effect.gen(function* () {
              if (option === "option_ready" && mode === "fail")
                return yield* new TaskLeaseError({ reason: "failed", detail: "No access." });
              if (option === "option_ready") {
                yield* Deferred.succeed(writing, undefined);
                yield* Deferred.await(unblock);
              }
              options.push(option);
            }),
        };
        const command = {
          relayOrigin: relay.origin,
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: "example-org/example-app",
          key: "1",
          projectBoard: { boardId: "delivery", itemId: "item_issue" },
        };
        yield* Effect.gen(function* () {
          const local = yield* leases(tracker, enrolledAs(login));
          expect((yield* local.take(command, true)).outcome).toBe("taken");
          const released = yield* local.release({
            ...command,
            reason: "done",
            freeToContinue: true,
          });
          const change = released.projectStatusProblem!.change;
          expect(change.action).toBe("release");
          options.length = 0;

          // Sandboxes are now required; the release retry itself needs no admission.
          mode = "block";
          const service = yield* leases(tracker, enrolledAs(login), 0, SANDBOX_REQUIRED);
          const retrying = yield* Effect.forkChild(
            Effect.result(service.take({ ...command, retryProjectStatus: change })),
          );
          yield* Deferred.await(writing);
          // An ordinary claim from another machine, with no booking, lands mid-write.
          const otherMachine = yield* leases(tracker, enrolledAs(login));
          const { projectBoard: _project, ...remote } = command;
          expect((yield* otherMachine.take(remote, true)).outcome).toBe("taken");
          yield* Deferred.succeed(unblock, undefined);
          const retried = yield* Fiber.join(retrying);

          expect(retried._tag).toBe("Failure");
          expect(options).toEqual(["option_ready"]);
          expect((yield* service.check(command)).pendingProjectStatus?.change.action).toBe("take");
        }).pipe(
          Effect.provideService(Trackers, () => ({
            tracker: "github",
            name: "GitHub",
            issues: undefined,
            pullRequests: null,
            commentEdits: undefined,
            headRef: undefined,
            projects,
          })),
        );
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        onFreshHub({ threads: [], reads: 0 }),
      ),
    ),
  );

  it.live("an environment that has not joined reads no snapshot, nor anything else", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        const first = yield* events.next(() => true, "the first state");
        expect(first.joined).toBe(false);
        expect(first.board).toBeNull();
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
        yield* Effect.sleep(400);
        expect(relay.requests).toEqual([]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("reads the head, fetches each file once by hash, and a 304 fetches nothing", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* join(fake, relay);
        yield* control(fake, "/board/seed", SEED);
        yield* control(fake, "/lease/age", { taskId: "t_stale", hours: 7 });
        yield* control(fake, "/lease/age", { taskId: "t_expired", hours: 25 });
        const state = yield* events.next(
          (event) =>
            leaseOf(event, "t_stale") === "stale" && leaseOf(event, "t_expired") === "expired",
          "the aged board",
        );
        const board = state.board!;
        expect(board.leases).toBe(true);
        expect(board.fetchedAt).not.toBeNull();
        expect(board.problem).toBeUndefined();
        expect(board.value!.boards[0]!.board!.columns.map((column) => column.title)).toEqual([
          "Free",
          "Taken",
          "Validating",
          "Stuck",
          "Shipped",
        ]);
        // The fake's two boards; the seed lands on the first, so the second is empty.
        expect(board.value!.boards.map((entry) => [entry.id, entry.title])).toEqual([
          ["platform", "Platform"],
          ["ops", "Ops"],
        ]);
        expect(board.value!.boards[1]!.board!.cards).toEqual([]);
        const columnOf = (id: string) =>
          allBoardCards(board.value).find((card) => card.task.id === id)?.column;
        expect(columnOf("t_free")).toBe("free");
        expect(columnOf("t_active")).toBe("taken");
        expect(columnOf("t_stale")).toBe("stuck");
        expect(columnOf("t_expired")).toBe("stuck");
        expect(leaseOf(state, "t_active")).toBe("active");
        expect(
          allBoardCards(board.value).find((card) => card.task.id === "t_free")?.lease,
        ).toBeUndefined();

        // A long heartbeat interval leaves the head unchanged, so the polls answer 304.
        const files = relay.requests.filter((request) => isFile(request.url));
        expect(files.length).toBeGreaterThan(0);
        expect(new Set(files.map((request) => request.url)).size).toBe(files.length);
        relay.requests.length = 0;
        yield* untilEnrolment(
          () =>
            relay.requests.filter((request) => isHead(request.url) && request.status === 304)
              .length >= 2,
          "two 304 heads",
        );
        const heads = relay.requests.filter((request) => isHead(request.url));
        expect(heads.filter((request) => request.status === 304).length).toBeGreaterThanOrEqual(2);
        for (const head of heads) expect(head.headers["if-none-match"]).toMatch(/^"sha256:/);
        expect(relay.requests.filter((request) => isFile(request.url))).toEqual([]);
      }).pipe(
        onFreshHub({ threads: [], reads: 0 }, { healthIntervalMs: 60_000, snapshotPollMs: 100 }),
      ),
    ),
  );

  it.live("reads the head again when a file answers 404", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        let refused = 0;
        relay.intercept = (request) => {
          if (!isFile(request.url) || refused > 0) return undefined;
          refused += 1;
          return {
            status: 404,
            body: JSON.stringify({
              error: { code: "not_found", message: "Not found.", retryable: false },
            }),
          };
        };
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", SEED);
        yield* join(fake, relay);
        yield* events.next((event) => allBoardCards(event.board?.value).length === 4, "the board");
        expect(refused).toBe(1);
        const urls = relay.requests.map((request) => request.url);
        const refusedAt = relay.requests.findIndex((request) => request.status === 404);
        const after = urls.slice(refusedAt + 1);
        // The next snapshot call is the head, read without If-None-Match, then the file again.
        const nextHead = relay.requests
          .slice(refusedAt + 1)
          .find((request) => isHead(request.url) || isFile(request.url))!;
        expect(isHead(nextHead.url)).toBe(true);
        expect(nextHead.headers["if-none-match"]).toBeUndefined();
        expect(after).toContain(urls[refusedAt]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("refuses a file that does not match its hash and keeps the last good board", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", SEED);
        yield* join(fake, relay);
        const good = yield* events.next(
          (event) => allBoardCards(event.board?.value).length === 4,
          "the board",
        );
        relay.rewrite = (request, body) =>
          isFile(request.url) ? body.replace(/"Rate limits"/g, '"Tampered"') : body;
        yield* control(fake, "/board/seed", { tasks: [{ id: "t_new", title: "Rate limits" }] });
        const refused = yield* events.next(
          (event) => event.board?.problem !== undefined,
          "the refused file",
        );
        expect(refused.board!.problem!.message).toContain("did not match relay v1");
        expect(refused.board!.value).toEqual(good.board!.value);
        expect(refused.board!.fetchedAt).not.toBeNull();

        relay.rewrite = undefined;
        const fixed = yield* events.next(
          (event) =>
            event.board?.problem === undefined && allBoardCards(event.board?.value).length === 1,
          "the new board",
        );
        expect(allBoardCards(fixed.board!.value)[0]!.task.title).toBe("Rate limits");
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("keeps the last good board with its age while the relay is away", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", SEED);
        yield* join(fake, relay);
        const good = yield* events.next(
          (event) => allBoardCards(event.board?.value).length === 4,
          "the board",
        );
        yield* Effect.promise(() => relay.close());
        const away = yield* events.next(
          (event) => event.board?.problem !== undefined,
          "the relay away",
        );
        expect(away.board!.problem!.message).toBe(
          `Cannot reach ${(yield* (yield* Enrolment.BanneretEnrolment).status(focus.origin)).displayName}.`,
        );
        expect(away.board!.value).toEqual(good.board!.value);
        expect(away.board!.fetchedAt).not.toBeNull();

        yield* Effect.promise(() => relay.reopen());
        yield* events.next(
          (event) => event.board?.problem === undefined && event.board?.value !== null,
          "the relay back",
        );
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live(
    "sends the board task id of a thread's linked issue, which keeps that lease active",
    () => {
      const world: World = { threads: [], reads: 0 };
      return withFake((fake, relay) =>
        Effect.gen(function* () {
          const events = yield* subscribe;
          // The fake names card N issue N of example-org/example-app; neither task has a branch.
          // The linked task is on the second board: every board's tasks can be linked.
          yield* control(fake, "/board/seed", {
            tasks: [
              { id: "t_other", title: "Other", holder: "bo-example" },
              { id: "t_linked", title: "Linked", holder: "ada-example", board: "ops" },
            ],
          });
          yield* control(fake, "/lease/age", { taskId: "t_linked", hours: 7 });
          yield* control(fake, "/lease/age", { taskId: "t_other", hours: 7 });
          const joined = yield* join(fake, relay);
          yield* assignProject(joined.workspaceId!);
          world.threads = [thread("th-linked", linkedTo("2")), thread("th-plain")];

          const active = yield* events.next(
            (event) => leaseOf(event, "t_linked") === "active",
            "the linked lease back to active",
          );
          // The heartbeat matched the task by id alone: the other stale lease stays stale.
          expect(leaseOf(active, "t_other")).toBe("stale");

          const bodies = relay.requests
            .filter((request) => request.method === "POST" && request.url === "/relay/v1/facts")
            .map((request) => JSON.parse(request.body) as { activity: Facts.ActivityFact[] });
          const facts = bodies.flatMap((body) => body.activity);
          expect(
            facts.some((fact) => fact.threadId === "th-linked" && fact.taskId === "t_linked"),
          ).toBe(true);
          expect(
            facts
              .filter((fact) => fact.threadId === "th-plain")
              .every((fact) => fact.taskId === undefined),
          ).toBe(true);
        }).pipe(onFreshHub(world)),
      );
    },
  );

  it.live("does not send the board again when only the work file changes", () => {
    const world: World = { threads: [], reads: 0 };
    return withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", SEED);
        const joined = yield* join(fake, relay);
        yield* assignProject(joined.workspaceId!);
        // The branch is shown in work but is absent from the Team session and board.
        world.threads = [thread("th-plain")];
        yield* events.next(
          (event) =>
            event.board?.value != null && event.team?.value?.office?.summary.agents.length === 1,
          "a settled board and team",
        );
        const before = relay.requests.filter((request) => isFile(request.url)).length;
        yield* events.reset;
        world.threads = [thread("th-plain", { branch: "work/another-unlinked-branch" })];
        yield* untilEnrolment(() => {
          const files = relay.requests.flatMap((request, index) =>
            isFile(request.url) ? [index] : [],
          );
          const changed = files[before];
          return (
            changed !== undefined &&
            relay.requests.slice(changed + 1).some((r) => isHead(r.url) && r.status !== undefined)
          );
        }, "the changed work file handled");
        expect(yield* events.count).toBe(0);
      }).pipe(onFreshHub(world)),
    );
  });
});

const isPage = (url: string, path: "/feed" | "/graveyard") =>
  url.startsWith(`/relay/v1${path}?`) || url === `/relay/v1${path}`;

describe("BanneretRelayFeed feed and graveyard", () => {
  it("preserves release and agent event types alongside merges", () => {
    const types = ["pr_merged", "release_published", "agent_started"];
    const entries = types.map((type, index) => ({
      id: `event-${index}`,
      type,
      at: "2026-11-26T10:00:00Z",
      summary: "An event from the relay.",
      importance: "normal",
    }));
    expect(reshapeFeedPage({ entries })?.entries).toEqual(entries);
  });

  it.live("an environment that has not joined pages nothing and calls no relay", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const feed = yield* focusedFeed;
        const events = yield* subscribe;
        const first = yield* events.next(() => true, "the first state");
        expect(first.feed).toBeNull();
        expect(first.graveyard).toBeNull();
        expect(yield* feed.feedPage("c_1")).toEqual({
          joined: false,
          value: null,
          fetchedAt: null,
        });
        expect(yield* feed.graveyardPage("c_1")).toEqual({
          joined: false,
          value: null,
          fetchedAt: null,
        });
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
        yield* Effect.sleep(400);
        expect(relay.requests).toEqual([]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("reads both files from the snapshot and pages older entries by cursor", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const feed = yield* focusedFeed;
        const events = yield* subscribe;
        yield* join(fake, relay);
        yield* control(fake, "/board/seed", SEED);
        yield* control(fake, "/feed/seed", {
          count: 105,
          type: "pr_merged",
          importance: "high",
          taskId: "t_active",
          by: "bo-example",
        });
        yield* control(fake, "/graveyard/seed", { count: 105, cause: "superseded by #12" });
        const state = yield* events.next(
          (event) =>
            event.feed?.value?.entries.length === 100 &&
            event.graveyard?.value?.entries.length === 100,
          "the feed and graveyard files",
        );
        const feedFile = state.feed!.value!;
        expect(state.feed!.problem).toBeUndefined();
        expect(state.feed!.fetchedAt).not.toBeNull();
        expect(feedFile.nextCursor).not.toBeNull();
        const newest = feedFile.entries[0]!;
        expect(newest.type).toBe("pr_merged");
        expect(newest.importance).toBe("high");
        expect(newest.summary).toBe("Feed entry 1 of 105.");
        expect(newest.author).toEqual({ login: "bo-example" });
        expect(newest.task?.id).toBe("t_active");
        expect(newest.task?.title).toBe("Guild invites");
        expect(newest.link).toBe(newest.task?.ref.url);
        expect(newest.status).toBe("planned");
        const graveyardFile = state.graveyard!.value!;
        expect(graveyardFile.nextCursor).not.toBeNull();
        expect(graveyardFile.entries[0]!.cause).toBe("superseded by #12");
        expect(graveyardFile.entries[0]!.task.title).toBe("Ruled dead task 1");
        expect(graveyardFile.entries[0]!.by).toBeUndefined();

        const older = yield* feed.feedPage(feedFile.nextCursor!);
        expect(older.joined).toBe(true);
        expect(older.problem).toBeUndefined();
        expect(older.value!.entries.map((entry) => entry.summary)).toEqual([
          "Feed entry 101 of 105.",
          "Feed entry 102 of 105.",
          "Feed entry 103 of 105.",
          "Feed entry 104 of 105.",
          "Feed entry 105 of 105.",
        ]);
        expect(older.value!.nextCursor).toBeNull();
        const olderGraves = yield* feed.graveyardPage(graveyardFile.nextCursor!);
        expect(olderGraves.value!.entries).toHaveLength(5);
        expect(
          olderGraves.value!.entries.every((entry) => entry.cause === "superseded by #12"),
        ).toBe(true);
        expect(olderGraves.value!.nextCursor).toBeNull();
        const pages = relay.requests.filter(
          (request) => isPage(request.url, "/feed") || isPage(request.url, "/graveyard"),
        );
        expect(pages.map((request) => request.url)).toEqual([
          `/relay/v1/feed?limit=100&cursor=${encodeURIComponent(feedFile.nextCursor!)}`,
          `/relay/v1/graveyard?limit=100&cursor=${encodeURIComponent(graveyardFile.nextCursor!)}`,
        ]);

        // A cursor the relay never issued is a problem on that page alone.
        const refused = yield* feed.feedPage("not-a-cursor");
        expect(refused.joined).toBe(true);
        expect(refused.value).toBeNull();
        expect(refused.problem?.message).toContain("answered 400");
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("reads the feed without a board section, and no graveyard without its flag", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body) as {
            sections?: Array<{ kind: string; flags: string[] }>;
          };
          // Only the enrolled answer carries sections.
          if (capabilities.sections === undefined) return body;
          capabilities.sections = capabilities.sections
            .filter((section) => section.kind !== "board")
            .map((section) => (section.kind === "feed" ? { ...section, flags: [] } : section));
          return JSON.stringify(capabilities);
        };
        const events = yield* subscribe;
        yield* control(fake, "/feed/seed", { count: 2 });
        yield* control(fake, "/graveyard/seed", { cause: "duplicate of #3" });
        yield* join(fake, relay);
        const state = yield* events.next(
          (event) => event.feed?.value?.entries.length === 2,
          "the feed file",
        );
        expect(state.sections).not.toContain("board");
        expect(state.board).toBeNull();
        expect(state.graveyard).toBeNull();
        expect(state.feed!.value!.nextCursor).toBeNull();
        expect(state.feed!.value!.entries[0]!.author).toBeUndefined();
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("keeps the last good feed with its age while the relay is away", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/feed/seed", { count: 3 });
        yield* control(fake, "/graveyard/seed", { cause: "superseded by #12" });
        yield* join(fake, relay);
        const good = yield* events.next(
          (event) =>
            event.feed?.value?.entries.length === 3 && event.graveyard?.value?.entries.length === 1,
          "the feed",
        );
        yield* Effect.promise(() => relay.close());
        const away = yield* events.next(
          (event) => event.feed?.problem !== undefined && event.graveyard?.problem !== undefined,
          "the relay away",
        );
        expect(away.feed!.problem!.message).toMatch(/^Cannot reach /);
        expect(away.feed!.value).toEqual(good.feed!.value);
        expect(away.feed!.fetchedAt).not.toBeNull();
        expect(away.graveyard!.value).toEqual(good.graveyard!.value);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );
});

const isTaskRead = (url: string) => url.startsWith("/relay/v1/tasks/");

describe("BanneretRelayFeed task read", () => {
  it.live("an environment that has not joined reads no task and calls no relay", () =>
    withFake((_fake, relay) =>
      Effect.gen(function* () {
        const feed = yield* focusedFeed;
        expect(yield* feed.task("t_active")).toEqual({
          joined: false,
          value: null,
          fetchedAt: null,
        });
        expect(relay.requests).toEqual([]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("reads one task with its preview and sign-off, and a 404 answers not found", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        // The founder's person id is in the capabilities `me`; the sign-off seed takes ids.
        let founderId: string | undefined;
        relay.rewrite = (request, body) => {
          if (request.url === "/relay/v1/capabilities") {
            const me = (JSON.parse(body) as { me?: { id?: string } }).me;
            if (me?.id !== undefined) founderId = me.id;
          }
          return body;
        };
        const feed = yield* focusedFeed;
        const events = yield* subscribe;
        yield* join(fake, relay);
        yield* events.next((event) => event.sectionsKnown, "the capabilities");
        expect(founderId).toBeDefined();
        yield* control(fake, "/board/seed", {
          tasks: [
            ...SEED.tasks,
            {
              id: "t_preview",
              title: "Preview task",
              restsOn: ["t_free"],
              preview: { state: "ready", url: "https://preview.example.com/t_preview" },
            },
          ],
        });

        const held = yield* feed.task("t_active");
        expect(held.joined).toBe(true);
        expect(held.problem).toBeUndefined();
        expect(held.notFound).toBeUndefined();
        expect(held.fetchedAt).not.toBeNull();
        expect(held.value!.task).toMatchObject({ id: "t_active", title: "Guild invites" });
        expect(held.value!.task.ref.url).toMatch(/^https:\/\//);
        expect(held.value!.task.openedAt).toEqual(expect.any(String));
        expect(held.value!.task.closedAt).toBeNull();
        expect(held.value!.prs).toEqual([]);
        expect(held.value!.lease?.holder).toEqual({ login: "bo-example" });
        expect(held.value!.lease?.state).toBe("active");
        expect(held.value!.preview).toBeUndefined();
        expect(held.value!.checked).toBeUndefined();

        const previewed = yield* feed.task("t_preview");
        expect(previewed.value!.preview).toEqual({
          state: "ready",
          url: "https://preview.example.com/t_preview",
        });
        expect(previewed.value!.restsOn).toEqual(["t_free"]);

        yield* control(fake, "/checked/seed", {
          taskId: "t_free",
          by: founderId,
        });
        const checked = yield* feed.task("t_free");
        expect(checked.value!.status).toBe("checked");
        expect(checked.value!.checked).toMatchObject({
          by: { login: "ada-example" },
          valid: true,
        });
        expect(checked.value!.checked!.ignoredReason).toBeUndefined();
        expect(checked.value!.prs.map((pr) => pr.state)).toEqual(["merged"]);
        expect(checked.value!.prs[0]?.checks).toEqual({ state: "passing" });
        expect(checked.value!.task.closedAt).toEqual(expect.any(String));

        expect(checked.value!.prs[0]?.rules).toMatchObject({
          baseBranch: "main",
          approvals: { required: 0 },
          youCanApprove: false,
        });

        const unknown = yield* feed.task("t_unknown/../x");
        expect(unknown).toMatchObject({ joined: true, value: null, notFound: true });
        expect(unknown.problem).toBeUndefined();
        expect(
          relay.requests.filter((request) => isTaskRead(request.url)).map((r) => r.url),
        ).toEqual([
          "/relay/v1/tasks/t_active",
          "/relay/v1/tasks/t_preview",
          "/relay/v1/tasks/t_free",
          `/relay/v1/tasks/${encodeURIComponent("t_unknown/../x")}`,
        ]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("a relay that cannot be reached is a problem on the read, not not-found", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const feed = yield* focusedFeed;
        yield* join(fake, relay);
        yield* control(fake, "/board/seed", SEED);
        relay.intercept = (request) =>
          isTaskRead(request.url) ? { status: 503, body: "{}" } : undefined;
        const down = yield* feed.task("t_active");
        expect(down.joined).toBe(true);
        expect(down.value).toBeNull();
        expect(down.notFound).toBeUndefined();
        expect(down.problem?.message).toBeDefined();
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );
});

describe("snapshot reshaping", () => {
  it("keeps project boards in both modes and decodes project metadata with the flag", () => {
    const index = {
      boards: [
        {
          id: "project",
          title: "Delivery",
          mode: "status",
          source: { kind: "project" },
          counts: { ready: 1 },
        },
        { id: "dev", title: "Development", mode: "dev", source: { kind: "filter" }, counts: {} },
      ],
    };
    const files = { "board.project": projectBoard };
    const plain = reshapeBoards(index, files)?.boards;
    expect(plain?.map(({ id }) => id)).toEqual(["project", "dev"]);
    expect(plain?.[0]?.board?.columns).toEqual(projectBoard.columns);
    expect(plain?.[0]?.board?.cards[0]?.task).toEqual(projectBoard.cards[0]?.task);
    expect(plain?.[0]?.board?.project).toBeUndefined();
    expect(plain?.[0]?.board?.cards[0]?.projectItem).toBeUndefined();
    const entry = reshapeBoards(index, files, true)?.boards[0];
    expect(entry?.board?.project).toEqual(projectBoard.project);
    expect(entry?.board?.columns).toEqual(projectBoard.columns);
    expect(entry?.board?.cards[0]?.projectItem).toEqual({
      ...projectBoard.cards[0]?.projectItem,
      assignee: { login: "member-a" },
    });
  });

  it("retains the host and thread of each active task observation", () => {
    const work = {
      working: {
        items: [
          { person: { login: "ada" }, task: { id: "t_1" }, state: "working" },
          {
            task: { id: "t_2" },
            state: "waiting",
            deepLink: { environmentId: "peer", threadId: "thread" },
          },
          { person: { login: "cy" }, task: { id: "t_3" }, state: "idle" },
          { person: { login: "di" }, task: { id: "t_4" }, state: "not_heard_from" },
          { person: { login: "ed" }, state: "working" },
        ],
      },
    };
    expect(liveTaskActivity(work)).toEqual([
      { taskId: "t_1" },
      { taskId: "t_2", environmentId: "peer", threadId: "thread" },
    ]);
    expect(liveTaskActivity(null)).toEqual([]);
  });

  it("matches a linked issue on tracker, host, scope and key, and drops a malformed card", () => {
    const board = reshapeBoard({
      state: "ok",
      notMeasured: [],
      columns: [{ id: "free", title: "Free" }],
      cards: [
        {
          task: {
            id: "t_gh",
            title: "A",
            ref: {
              tracker: "github",
              host: "github.com",
              scope: "example-org/app",
              key: "7",
              url: "https://x",
            },
            openedAt: "2026-11-20T09:00:00Z",
            closedAt: null,
          },
          kind: "issue",
          column: "free",
          status: "planned",
          statusWhy: "Open.",
          prs: [
            { number: 3, url: "https://x/pull/3", state: "closed" },
            { number: 4, url: "https://x/pull/4", state: "open", checks: { state: "failing" } },
            { number: "5", url: "https://x/pull/5", state: "open" },
          ],
          assignees: [{ id: "p_1", login: "bo" }, { id: "p_2" }],
          restsOn: [],
        },
        {
          task: {
            id: "t_ghe",
            title: "B",
            ref: {
              tracker: "github",
              host: "ghe.example.com",
              scope: "example-org/app",
              key: "8",
              url: "https://y",
            },
            openedAt: "2026-11-20T09:00:00Z",
            closedAt: "2026-11-21T09:00:00Z",
          },
          kind: "pull_request",
          column: "free",
          status: "planned",
          statusWhy: "Open.",
          restsOn: [],
        },
        { task: { id: "t_bad" }, column: "free" },
        {
          task: {
            id: "t_undated",
            title: "C",
            ref: {
              tracker: "github",
              host: "github.com",
              scope: "example-org/app",
              key: "9",
              url: "https://z",
            },
          },
          kind: "issue",
          column: "free",
          status: "planned",
          statusWhy: "Open.",
          prs: [],
          restsOn: [],
        },
      ],
    })!;
    expect(board.cards.map((card) => card.task.id)).toEqual(["t_gh", "t_ghe"]);
    expect(board.cards[0]?.prs).toEqual([
      { number: 3, url: "https://x/pull/3", state: "closed" },
      { number: 4, url: "https://x/pull/4", state: "open", checks: { state: "failing" } },
    ]);
    expect(board.cards[1]?.prs).toEqual([]);
    // Assignees keep their logins; one with no login is dropped, and a missing list is empty.
    expect(board.cards[0]?.assignees).toEqual([{ login: "bo" }]);
    expect(board.cards[1]?.assignees).toEqual([]);
    expect(board.cards[1]?.task.closedAt).toBe("2026-11-21T09:00:00Z");
    const index = board.cards.map((card) => ({
      id: card.task.id,
      tracker: card.task.ref.tracker,
      host: card.task.ref.host,
      scope: card.task.ref.scope,
      key: card.task.ref.key,
    }));
    const link = (host: string, key: string) => ({
      tracker: "github",
      host,
      scope: "Example-Org/App",
      key,
    });
    expect(taskIdForLinks(index, [link("github.com", "7")])).toBe("t_gh");
    expect(taskIdForLinks(index, [link("github.com", "8")])).toBeUndefined();
    expect(taskIdForLinks(index, [link("GHE.example.com", "8")])).toBe("t_ghe");
    expect(taskIdForLinks(index, [link("github.com", "9"), link("github.com", "7")])).toBe("t_gh");
    expect(taskIdForLinks(index, [])).toBeUndefined();
    expect(board.cards[1]?.kind).toBe("pull_request");
  });

  it("drops a card without its kind", () => {
    const board = reshapeBoard({
      state: "ok",
      notMeasured: [],
      columns: [],
      cards: [
        {
          task: {
            id: "t_1",
            title: "A",
            ref: {
              tracker: "github",
              host: "github.com",
              scope: "o/r",
              key: "1",
              url: "https://x",
            },
            openedAt: "2026-11-20T09:00:00Z",
            closedAt: null,
          },
          column: "free",
          status: "planned",
          statusWhy: "Open.",
          prs: [],
          assignees: [],
          restsOn: [],
        },
      ],
    })!;
    expect(board.cards).toEqual([]);
  });

  it("reads the boards index with each board's file, keeping an entry whose file is missing", () => {
    const file = {
      state: "ok",
      notMeasured: [],
      columns: [{ id: "free", title: "Free" }],
      cards: [],
    };
    expect(boardHeadKeys(["needs", "boards", "board.platform", "board.bad key", "board."])).toEqual(
      ["boards", "board.platform"],
    );
    const boards = reshapeBoards(
      {
        boards: [
          {
            id: "platform",
            title: "Platform",
            mode: "dev",
            source: { kind: "filter" },
            counts: { free: 0, x: -1 },
          },
          {
            id: "ops",
            title: "Ops",
            mode: "status",
            source: { kind: "project", url: "https://p" },
            counts: {},
          },
          { id: "platform", title: "Again", mode: "dev", source: { kind: "filter" }, counts: {} },
          { id: "no title", mode: "dev", source: { kind: "filter" }, counts: {} },
        ],
      },
      { "board.platform": file },
    )!;
    expect(boards.boards.map((entry) => [entry.id, entry.title, entry.mode])).toEqual([
      ["platform", "Platform", "dev"],
      ["ops", "Ops", "status"],
    ]);
    expect(boards.boards[0]!.counts).toEqual({ free: 0 });
    expect(boards.boards[0]!.board?.columns).toEqual([{ id: "free", title: "Free" }]);
    expect(boards.boards[1]!.source).toEqual({ kind: "project", url: "https://p" });
    expect(boards.boards[1]!.board).toBeNull();
    expect(reshapeBoards({ nope: [] }, {})).toBeUndefined();
  });
});

const MAP_BOARD = {
  tasks: [
    { id: "t_signin", title: "Sign-in page", column: "shipped", status: "built" },
    { id: "t_profile", title: "Profile blocks", status: "needs_you" },
  ],
};

/** Stages listed out of order; the fake's board cards have keys "1", "2" in seed order. */
const MAP_PLAN = {
  version: 1,
  generatedAt: "2026-11-26T09:00:00Z",
  stages: [
    { id: "s2", title: "Social", order: 20 },
    { id: "s1", title: "Foundations", order: 10 },
  ],
  items: [
    {
      id: "profile-blocks",
      stageId: "s2",
      title: "Profile blocks",
      task: { tracker: "github", host: "github.com", scope: "example-org/example-app", key: "2" },
    },
    { id: "rate-limits", stageId: "s2", title: "Rate limits", restsOn: ["profile-blocks"] },
    {
      id: "sign-in",
      stageId: "s1",
      title: "Sign-in page",
      task: { tracker: "github", host: "github.com", scope: "example-org/example-app", key: "1" },
    },
  ],
};

const CYCLE_PLAN = {
  version: 1,
  generatedAt: "2026-11-26T09:00:00Z",
  stages: [{ id: "s1", title: "One", order: 1 }],
  items: [
    { id: "a", stageId: "s1", title: "A", restsOn: ["b"] },
    { id: "b", stageId: "s1", title: "B", restsOn: ["a"] },
  ],
};

describe("BanneretRelayFeed map from the snapshot", () => {
  it.live("keeps the board and built map readable and retries the unavailable feed", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* control(fake, "/map/seed", MAP_PLAN);
        yield* control(fake, "/feed/seed", { count: 1, type: "pr_merged" });
        const blockedFiles = new Map<string, string>();
        let feedAvailable = false;
        relay.rewrite = (request, body) => {
          if (isHead(request.url) && body !== "") {
            const files = (JSON.parse(body) as { files: Record<string, string> }).files;
            for (const key of ["work", "feed"]) {
              const reference = files[key];
              if (reference)
                blockedFiles.set(key, "/relay/v1/snapshot/files/" + reference.slice(7));
            }
          }
          return body;
        };
        relay.intercept = (request) =>
          request.url === blockedFiles.get("work") ||
          (!feedAvailable && request.url === blockedFiles.get("feed"))
            ? { status: 503, body: "{}" }
            : undefined;
        const events = yield* subscribe;
        yield* join(fake, relay);
        const state = yield* events.next(
          (event) => event.feed?.problem !== undefined,
          "the unavailable feed file",
        );
        expect(state.board?.problem).toBeUndefined();
        expect(allBoardCards(state.board?.value)).toHaveLength(2);
        expect(state.map?.problem).toBeUndefined();
        expect(state.map?.value?.counters.byStatus.built).toBe(1);

        feedAvailable = true;
        yield* RelayFeed.rpcHandlers[BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot]({
          relayOrigin: relay.origin,
        });
        const recovered = yield* subscribe;
        const latest = yield* recovered.next(() => true, "the feed after Retry returns");
        expect(latest.feed?.value?.entries[0]?.type).toBe("pr_merged");
        expect(latest.feed?.problem).toBeUndefined();
      }).pipe(
        onFreshHub({ threads: [], reads: 0 }, { healthIntervalMs: 60_000, snapshotPollMs: 60_000 }),
      ),
    ),
  );

  it.live("an environment that has not joined reads no map, nor anything else", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* control(fake, "/map/seed", MAP_PLAN);
        const events = yield* subscribe;
        const first = yield* events.next(() => true, "the first state");
        expect(first.joined).toBe(false);
        expect(first.map).toBeNull();
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
        yield* Effect.sleep(400);
        expect(relay.requests).toEqual([]);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("reads the map with its stages, items, tasks and counters, and keeps it while away", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* control(fake, "/map/seed", MAP_PLAN);
        yield* join(fake, relay);
        const state = yield* events.next(
          (event) => (event.map?.value?.items.length ?? 0) === 3,
          "the map",
        );
        expect(state.sections).toContain("map");
        const read = state.map!;
        expect(read.restsOn).toBe(true);
        expect(read.problem).toBeUndefined();
        expect(read.fetchedAt).not.toBeNull();
        expect(read.atWork).toEqual([]);
        const map = read.value!;
        expect(map.state).toBe("ok");
        expect(map.stages.map((stage) => stage.id)).toEqual(["s1", "s2"]);
        expect(map.items.map((item) => item.id)).toEqual([
          "sign-in",
          "profile-blocks",
          "rate-limits",
        ]);
        const item = (id: string) => map.items.find((candidate) => candidate.id === id)!;
        expect(item("sign-in").status).toBe("built");
        expect(item("sign-in").task?.id).toBe("t_signin");
        expect(item("sign-in").task?.ref.key).toBe("1");
        expect(item("profile-blocks").task?.title).toBe("Profile blocks");
        expect(item("rate-limits").task).toBeUndefined();
        expect(item("rate-limits").restsOn).toEqual(["profile-blocks"]);
        expect(item("rate-limits").status).toBe("blocked");
        expect(item("rate-limits").blockedBy).toEqual(["profile-blocks"]);
        expect(item("profile-blocks").blockedBy).toEqual([]);
        expect(item("rate-limits").statusWhy).toContain('"Profile blocks"');
        expect(item("sign-in").task?.openedAt).toEqual(expect.any(String));
        expect(map.counters.byStatus).toEqual({ built: 1, needs_you: 1, blocked: 1 });
        expect(map.counters.byStage).toEqual({
          s1: { built: 1 },
          s2: { needs_you: 1, blocked: 1 },
        });

        yield* Effect.promise(() => relay.close());
        const away = yield* events.next(
          (event) => event.map?.problem !== undefined,
          "the relay away",
        );
        expect(away.map!.problem!.message).toMatch(/^Cannot reach /);
        expect(away.map!.value).toEqual(map);
        expect(away.map!.fetchedAt).not.toBeNull();
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("keeps the index and healthy plans when a plan snapshot file cannot be read", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        const accounts = {
          id: "accounts",
          title: "Accounts",
          location: { source: "file", path: "/plans/accounts.json" },
        };
        const reports = {
          id: "reports",
          title: "Reports",
          location: { source: "file", path: "/plans/reports.json" },
        };
        const blockedRef = "accounts:profile-blocks";
        const reportsPlan = {
          ...MAP_PLAN,
          items: [{ id: "access", stageId: "s1", title: "Reports access", restsOn: [blockedRef] }],
        };
        let reportHash: string | undefined;
        relay.rewrite = (request, body) => {
          if (isHead(request.url) && body !== "") {
            reportHash = (JSON.parse(body) as { files: Record<string, string> }).files[
              "map.reports"
            ]?.slice(7);
          }
          return body;
        };
        relay.intercept = (request) =>
          reportHash && request.url === `/relay/v1/snapshot/files/${reportHash}`
            ? { status: 503, body: "{}" }
            : undefined;
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* control(fake, "/map/seed", {
          maps: [
            { ...accounts, plan: MAP_PLAN },
            { ...reports, plan: reportsPlan },
          ],
        });
        const joined = yield* join(fake, relay);
        const switches = yield* FeatureSettings.Features;
        const first = yield* events.next(
          (event) => event.map?.maps?.length === 2,
          "the index with one unreadable file",
        );
        expect(first.map?.problem).toBeUndefined();
        expect(first.map?.maps?.map(({ id, map }) => [id, map?.state])).toEqual([
          ["accounts", "ok"],
          ["reports", undefined],
        ]);

        relay.intercept = undefined;
        const recovered = yield* events.next(
          (event) => event.map?.maps?.[1]?.map?.state === "ok",
          "the same file after a successful retry",
        );
        expect(recovered.map?.maps?.[1]?.map?.items[0]).toMatchObject({
          status: "blocked",
          blockedBy: [blockedRef],
        });
        yield* switches.set({ workspaceId: joined.workspaceId!, feature: "maps", enabled: false });
        yield* events.next((event) => event.map === null, "the map switch hides all maps");
        yield* switches.set({ workspaceId: joined.workspaceId!, feature: "maps", enabled: true });
        yield* events.next((event) => event.map?.maps?.[1]?.map?.state === "ok", "the maps return");
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("shows the map when a plan appears after joining, and drops it when the plan goes", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* join(fake, relay);
        const before = yield* events.next(
          (event) => event.sectionsKnown && allBoardCards(event.board?.value).length === 2,
          "the board",
        );
        expect(before.sections).not.toContain("map");
        expect(before.map).toBeNull();

        yield* control(fake, "/map/seed", MAP_PLAN);
        const shown = yield* events.next(
          (event) => (event.map?.value?.items.length ?? 0) === 3,
          "the map after capabilities.changed",
        );
        expect(shown.sections).toContain("map");

        yield* control(fake, "/map/seed", { plan: null });
        const gone = yield* events.next(
          (event) => event.map === null && !event.sections.includes("map"),
          "the map gone",
        );
        expect(allBoardCards(gone.board?.value)).toHaveLength(2);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("never fetches the map file while capabilities carry no map section", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const mapRefs = new Set<string>();
        relay.rewrite = (request, body) => {
          if (isHead(request.url)) {
            // A 304 head has no body.
            if (body === "") return body;
            const ref = (JSON.parse(body) as { files?: Record<string, string> }).files?.map;
            if (ref !== undefined) mapRefs.add(ref.replace(/^sha256:/, ""));
            return body;
          }
          return body;
        };
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body) as { sections?: Array<{ kind: string }> };
          if (capabilities.sections === undefined) return body;
          capabilities.sections = capabilities.sections.filter((section) => section.kind !== "map");
          return JSON.stringify(capabilities);
        };
        const events = yield* subscribe;
        yield* control(fake, "/board/seed", MAP_BOARD);
        yield* control(fake, "/map/seed", MAP_PLAN);
        yield* join(fake, relay);
        const state = yield* events.next(
          (event) => allBoardCards(event.board?.value).length === 2,
          "the board",
        );
        // Let a few more polls of the head pass.
        relay.requests.length = 0;
        yield* untilEnrolment(
          () => relay.requests.filter((request) => isHead(request.url)).length >= 2,
          "two more heads",
        );
        expect(state.sections).not.toContain("map");
        expect(state.map).toBeNull();
        // The head names the map, but the Hub never asks for it.
        expect(mapRefs.size).toBeGreaterThan(0);
        const fetched = relay.requests
          .filter((request) => isFile(request.url))
          .map((request) => request.url.slice("/relay/v1/snapshot/files/".length));
        for (const hex of mapRefs) expect(fetched).not.toContain(hex);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("passes a plan that is not measured through with its reason and detail", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        yield* control(fake, "/map/seed", { plan: { unreadable: true } });
        yield* join(fake, relay);
        const unreadable = yield* events.next(
          (event) => event.map?.value?.state === "not_measured",
          "the unreadable map",
        );
        const first = unreadable.map!.value!;
        expect(first.items).toEqual([]);
        expect(first.stages).toEqual([]);
        expect(first.notMeasured).toHaveLength(1);
        expect(first.notMeasured[0]).toMatchObject({
          source: "stage_plan",
          reason: "unreachable",
          detail: "The stage plan file could not be read.",
        });

        yield* control(fake, "/map/seed", { plan: CYCLE_PLAN });
        const malformed = yield* events.next(
          (event) => event.map?.value?.notMeasured[0]?.reason === "malformed",
          "the malformed map",
        );
        const line = malformed.map!.value!.notMeasured[0]!;
        expect(line.detail).toBeTypeOf("string");
        expect(line.detail!.length).toBeGreaterThan(0);
        expect(malformed.map!.problem).toBeUndefined();
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );
});

describe("reshapeMap", () => {
  it("keeps whole counts and complete items, and drops the rest", () => {
    const map = reshapeMap({
      state: "ok",
      notMeasured: [],
      stages: [
        { id: "s1", title: "One", order: 1 },
        { id: "s2", title: "Two" },
      ],
      items: [
        {
          id: "a",
          stageId: "s1",
          title: "A",
          status: "blocked",
          statusWhy: "Blocked by B.",
          restsOn: ["b"],
          blockedBy: ["b", 7],
        },
        { id: "b", stageId: "s1", title: "B", status: "planned", restsOn: [] },
        { id: "c", stageId: "s1", title: "C", status: "planned", statusWhy: "Open.", task: {} },
      ],
      counters: {
        byStatus: { planned: 2, built: -1, checked: 1.5, sent_back: "3" },
        byStage: { s1: { planned: 2 }, s2: "nothing" },
      },
    });
    expect(map?.stages.map((stage) => stage.id)).toEqual(["s1"]);
    expect(map?.items.map((item) => item.id)).toEqual(["a", "c"]);
    expect(map?.items[1]?.task).toBeUndefined();
    expect(map?.items[1]?.restsOn).toEqual([]);
    expect(map?.items[0]?.blockedBy).toEqual(["b"]);
    expect(map?.items[1]?.blockedBy).toEqual([]);
    expect(map?.counters).toEqual({
      byStatus: { planned: 2 },
      byStage: { s1: { planned: 2 }, s2: {} },
    });
    expect(reshapeMap({ items: [] })).toBeUndefined();
  });
});

describe("lastRelease", () => {
  const task = {
    id: "t_1",
    title: "A",
    ref: {
      tracker: "github",
      host: "github.com",
      scope: "example-org/app",
      key: "7",
      url: "https://x",
    },
    openedAt: "2026-11-20T09:00:00Z",
    closedAt: null,
  };
  const card = (lastRelease: unknown) => ({
    task,
    kind: "issue",
    column: "free",
    status: "planned",
    statusWhy: "Open.",
    lastRelease,
    prs: [],
    restsOn: [],
  });
  const release = {
    by: { id: "p_1", login: "ada-example" },
    at: "2026-11-26T09:12:00Z",
    reason: "out_of_usage",
    freeToContinue: true,
    reasonText: "limits",
    note: "Goal: invites\nNext: the 429",
  };
  const expected = {
    by: { login: "ada-example" },
    at: "2026-11-26T09:12:00Z",
    reason: "out_of_usage",
    freeToContinue: true,
    reasonText: "limits",
    note: "Goal: invites\nNext: the 429",
  };
  const board = (cards: unknown[]) =>
    reshapeBoard({ state: "ok", notMeasured: [], columns: [], cards })!;

  it("passes a board card's last release through, with its note", () => {
    expect(board([card(release)]).cards[0]?.lastRelease).toEqual(expected);
  });

  it("passes the task read's last release through", () => {
    expect(reshapeTask(card(release))?.lastRelease).toEqual(expected);
  });

  it("drops a malformed last release but keeps the card, and caps its text", () => {
    const cards = board([
      card({ ...release, freeToContinue: "yes" }),
      card({ ...release, by: {} }),
      card({
        ...release,
        reasonText: "é".repeat(300),
        note: "€".repeat(1000),
      }),
    ]).cards;
    expect(cards).toHaveLength(3);
    expect(cards[0]?.lastRelease).toBeUndefined();
    expect(cards[1]?.lastRelease).toBeUndefined();
    expect(Array.from(cards[2]?.lastRelease?.reasonText ?? "")).toHaveLength(200);
    expect(new TextEncoder().encode(cards[2]?.lastRelease?.note ?? "").length).toBe(2046);
  });
});

describe("BanneretRelayFeed team from the snapshot", () => {
  const orchestrator = thread("thread-team-lead");
  const helper = thread("thread-team-helper", {
    providerInstanceId: CURSOR_INSTANCE,
    modelSelection: { instanceId: CURSOR_INSTANCE, model: "composer-2" },
    lineage: {
      parentThreadId: ThreadId.make("thread-team-lead"),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make("thread-team-lead"),
    },
    status: "waiting",
    activityRunStatus: "waiting",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("req-team"),
      kind: "command",
      createdAt: at(EPOCH),
    },
  });

  it.live(
    "reads each person with their machines and live sessions, the helper under its lead",
    () =>
      withFake((fake, relay) =>
        Effect.gen(function* () {
          const events = yield* subscribe;
          const joined = yield* join(fake, relay);
          yield* assignProject(joined.workspaceId!);
          const state = yield* events.next(
            (event) => event.team?.value?.office?.summary.hallway.counts.waiting === 1,
            "the team",
          );
          expect(state.sections).toContain("team");
          expect(state.team!.problem).toBeUndefined();
          const person = state.team!.value!.people[0]!;
          expect(person.role).toEqual({ id: "founder", name: "Founder" });
          expect(person.machines).toHaveLength(0);
          expect(person.sessions).toHaveLength(0);
          const feed = yield* RelayFeed.BanneretRelayFeed;
          const hallway =
            "/relay/v1/snapshot/files/" + state.team!.value!.office!.files["team.hallway"];
          expect(relay.requests.filter((r) => r.url === hallway)).toHaveLength(0);
          const page = yield* feed.room(focus.origin, null);
          expect(relay.requests.filter((r) => r.url === hallway)).toHaveLength(1);
          const [lead, child] = page!.sessions;
          expect(lead!.state).toBe("working");
          expect(lead!.machineId).toBeUndefined();
          expect(lead!.provider).toBe("claudeAgent");
          expect(child!.parentId).toBe(lead!.id);
          expect(child!.provider).toBe("cursor");
          expect(child!.state).toBe("waiting");
          expect(child!.waiting).toBe("permission");
        }).pipe(onFreshHub({ threads: [orchestrator, helper], reads: 0 })),
      ),
  );

  it.live("stops office reads while continuing the shared relay feed", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        const joined = yield* join(fake, relay);
        const switches = yield* FeatureSettings.Features;
        const feed = yield* RelayFeed.BanneretRelayFeed;
        yield* assignProject(joined.workspaceId!);
        const before = yield* events.next((event) => !!event.team?.value?.office, "the team");
        const roomFile = before.team?.value?.office?.files["team.hallway"];
        expect(roomFile).toBeDefined();
        yield* switches.set({
          workspaceId: joined.workspaceId!,
          feature: "teamOffice",
          enabled: false,
        });
        yield* events.next((event) => !event.team?.value?.office, "office off");
        relay.requests.length = 0;
        expect(yield* Effect.flip(feed.agents(relay.origin, ""))).toMatchObject({
          code: "feature_unavailable",
        });
        expect(yield* Effect.flip(feed.room(relay.origin, null))).toMatchObject({
          code: "feature_unavailable",
        });
        yield* control(fake, "/feed/seed", { count: 1 });
        yield* events.next((event) => event.feed?.value?.entries.length === 1, "shared feed");
        expect(
          relay.requests.some(
            (request) => request.url.includes("/team/") || request.url.endsWith("/" + roomFile),
          ),
        ).toBe(false);
        yield* switches.set({
          workspaceId: joined.workspaceId!,
          feature: "teamOffice",
          enabled: true,
        });
        yield* events.next((event) => !!event.team?.value?.office, "office restored");
      }).pipe(onFreshHub({ threads: [orchestrator], reads: 0 })),
    ),
  );

  it.live.each(["today", "pinnedChats"] as const)("stops relay calls for %s", (feature) =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const events = yield* subscribe;
          const joined = yield* join(fake, relay);
          const switches = yield* FeatureSettings.Features;
          const feed = yield* RelayFeed.BanneretRelayFeed;
          yield* events.next(
            (event) =>
              event.live && (feature === "today" || event.chatFlags?.includes("pins") === true),
            "feature offered",
          );
          const run = Effect.suspend(() =>
            feature === "today"
              ? feed.today(relay.origin).pipe(Effect.map((result) => result.code))
              : feed
                  .chat(relay.origin, { kind: "pin", id: "c_general" })
                  .pipe(Effect.map((result) => (result.ok ? undefined : result.code))),
          );
          const relevant = () =>
            relay.requests.filter((request) =>
              feature === "today"
                ? request.url.startsWith("/relay/v1/today")
                : request.url.includes("/pin"),
            ).length;
          yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: false });
          const before = relevant();
          expect(yield* run).toBe("feature_unavailable");
          expect(relevant()).toBe(before);
          yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: true });
          expect(yield* run).not.toBe("feature_unavailable");
          expect(relevant()).toBeGreaterThan(before);
        }).pipe(onFreshHub({ threads: [], reads: 0 })),
      { chat: true },
    ),
  );

  it.live.each(["boards", "feed"] as const)("hides snapshots snapshot files for %s", (feature) =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const events = yield* subscribe;
        const joined = yield* join(fake, relay);
        const switches = yield* FeatureSettings.Features;
        const section = feature === "boards" ? "board" : "feed";
        const before = yield* events.next(
          (event) => event[section]?.value != null,
          "feature snapshot loaded",
        );
        yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: false });
        yield* events.next((event) => event[section] === null, "feature snapshot hidden");
        // Needs is read through the same relay even when this independent surface is off.
        const feed = yield* RelayFeed.BanneretRelayFeed;
        expect((yield* feed.needs(relay.origin, undefined)).joined).toBe(true);
        yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: true });
        const restored = yield* events.next(
          (event) => event[section]?.value != null,
          "feature snapshot restored",
        );
        expect(restored[section]?.value).toEqual(before[section]?.value);
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live.each(["asks", "teamChat", "tasksAndLeases", "needsYou", "feed"] as const)(
    "rejects disabled relay calls for %s before contacting the relay",
    (feature) =>
      withFake(
        (fake, relay) =>
          Effect.gen(function* () {
            const events = yield* subscribe;
            const joined = yield* join(fake, relay);
            const switches = yield* FeatureSettings.Features;
            const feed = yield* RelayFeed.BanneretRelayFeed;
            yield* events.next((event) => event.live, "relay connected");
            yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: false });
            const before = relay.requests.length;
            const result = yield* feature === "asks"
              ? feed.chat(relay.origin, { kind: "ownerAsks", state: "waiting_owner" })
              : feature === "teamChat"
                ? feed.chat(relay.origin, { kind: "list" })
                : feature === "tasksAndLeases"
                  ? feed.task(relay.origin, "t_free")
                  : feature === "needsYou"
                    ? feed.needs(relay.origin, undefined)
                    : feed.feedPage(relay.origin, "older");
            expect(result).toHaveProperty("code", "feature_unavailable");
            const disabled = relay.requests
              .slice(before)
              .filter((request) =>
                /^\/relay\/v1\/(chat|tasks|needs|feed)(\/|\?|$)/.test(request.url),
              );
            expect(disabled).toEqual([]);
          }).pipe(onFreshHub({ threads: [], reads: 0 })),
        { chat: true },
      ),
  );

  it.live("filters fresh and cached Needs you and Today by the current source choices", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const joined = yield* join(fake, relay);
        const feed = yield* RelayFeed.BanneretRelayFeed;
        const switches = yield* FeatureSettings.Features;
        const kinds = ["review_request", "handoff_stalled", "lease", "mention"];
        const items = kinds.map((kind) => ({
          id: kind,
          kind,
          title: kind,
          createdAt: "2026-11-26T10:00:00.000Z",
        }));
        relay.rewrite = (request, body) => {
          if (request.url.startsWith("/relay/v1/needs"))
            return JSON.stringify({ items, nextCursor: null });
          if (request.url.startsWith("/relay/v1/today")) {
            const today = JSON.parse(body);
            return JSON.stringify({
              ...today,
              needsYou: { ...today.needsYou, items, nextCursor: null },
            });
          }
          return body;
        };
        // Nothing here names a source, so each row opens as itself.
        const shown = items.map((item) => ({ ...item, locator: { kind: "inline" } }));
        expect(yield* feed.needs(relay.origin, undefined)).toHaveProperty("value.items", shown);
        expect(yield* feed.today(relay.origin)).toHaveProperty("value.needsYou.items", shown);
        for (const feature of ["reviewRequests", "handoffs", "tasksAndLeases"] as const)
          yield* switches.set({ workspaceId: joined.workspaceId!, feature, enabled: false });

        for (const reachable of [true, false]) {
          relay.intercept = reachable
            ? undefined
            : (request) =>
                /^\/relay\/v1\/(needs|today)\b/.test(request.url)
                  ? { status: 503, body: "{}" }
                  : undefined;
          expect(
            (yield* feed.needs(relay.origin, undefined)).value?.items.map((item) => item.kind),
          ).toEqual(["mention"]);
          expect(
            (yield* feed.today(relay.origin)).value?.needsYou.items.map((item) => item.kind),
          ).toEqual(["mention"]);
        }
      }).pipe(onFreshHub({ threads: [], reads: 0 })),
    ),
  );

  it.live("refuses tracker writes when Provider integrations are off", () =>
    withFake(
      (fake, relay) =>
        Effect.gen(function* () {
          const events = yield* subscribe;
          const joined = yield* join(fake, relay);
          yield* events.next(
            (event) => event.chatFlags?.includes("promote") === true,
            "tracker actions offered",
          );
          const feed = yield* RelayFeed.BanneretRelayFeed;
          const switches = yield* FeatureSettings.Features;
          yield* switches.set({
            workspaceId: joined.workspaceId!,
            feature: "providerIntegrations",
            enabled: false,
          });
          expect(
            yield* feed.chat(relay.origin, { kind: "postReview", id: "review-a" }),
          ).toHaveProperty("code", "feature_unavailable");
          expect(
            yield* feed.chat(relay.origin, {
              kind: "promote",
              id: "message-a",
              tracker: "github",
              scope: "example/project",
              key: "1",
              host: "github.com",
              hubOrigin: "https://hub.example.test",
            }),
          ).toHaveProperty("code", "feature_unavailable");
        }).pipe(onFreshHub({ threads: [], reads: 0 })),
      { chat: { reviews: { enabled: true } }, promote: true },
    ),
  );

  it.live("reads no team while the relay does not advertise it", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        relay.rewriteSignedCapabilities = (body) => {
          const capabilities = JSON.parse(body) as { sections?: Array<{ kind: string }> };
          if (capabilities.sections === undefined) return body;
          capabilities.sections = capabilities.sections.filter(
            (section) => section.kind !== "team",
          );
          return JSON.stringify(capabilities);
        };
        const events = yield* subscribe;
        yield* control(fake, "/feed/seed", { count: 1 });
        yield* join(fake, relay);
        const state = yield* events.next(
          (event) => event.feed?.value?.entries.length === 1,
          "the feed file",
        );
        expect(state.sections).not.toContain("team");
        expect(state.team).toBeNull();
      }).pipe(onFreshHub({ threads: [orchestrator], reads: 0 })),
    ),
  );
});

it("excludes revoked machines from the Team directory", () => {
  const machines = machinesByOwner({
    items: [
      { id: "m_1", ownerId: "p_ada", label: "Ada server", kind: "server", connected: true },
      {
        id: "m_2",
        ownerId: "p_ada",
        label: "Ada old laptop",
        kind: "laptop",
        connected: false,
        revokedAt: "2026-11-24T18:00:00Z",
      },
    ],
  });
  expect(machines.get("p_ada")?.map((m) => m.label)).toEqual(["Ada server"]);
});

describe("task refs", () => {
  const ref = {
    tracker: "github",
    host: "github.com",
    scope: "example-org/example-app",
    key: "7",
    url: "https://github.com/example-org/example-app/issues/7",
  };

  it("reads a ref with its host, and drops one without, never guessing a host", () => {
    expect(boardTaskRef(ref)).toEqual(ref);
    const { host: _host, ...withoutHost } = ref;
    expect(boardTaskRef(withoutHost)).toBeUndefined();
  });
});

it.effect("only schedules one hand-off timer while Orchestrators is on", () =>
  Effect.gen(function* () {
    const updates = yield* Queue.unbounded<void>();
    let on = false;
    let reads = 0;
    let runs = 0;
    yield* Queue.offer(updates, undefined);
    yield* RelayFeed.reconcileHandoffsWhileEnabled(
      Effect.sync(() => {
        reads++;
        return on;
      }),
      Stream.fromQueue(updates),
      Effect.sync(() => {
        runs++;
      }),
    ).pipe(Effect.forkScoped);

    yield* TestClock.adjust("30 seconds");
    expect(reads).toBe(1);
    expect(runs).toBe(0);
    on = true;
    yield* Queue.offer(updates, undefined);
    yield* TestClock.adjust("5 seconds");
    expect(runs).toBe(1);
    yield* Queue.offer(updates, undefined);
    yield* TestClock.adjust("5 seconds");
    expect(runs).toBe(2);

    on = false;
    yield* Queue.offer(updates, undefined);
    yield* TestClock.adjust("30 seconds");
    expect(runs).toBe(2);
    expect(reads).toBe(6);
    on = true;
    yield* Queue.offer(updates, undefined);
    yield* TestClock.adjust("10 seconds");
    expect(runs).toBe(4);
  }),
);

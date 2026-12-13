// oxlint-disable effecttsgo/node-builtin-import -- the new folder is made on a real temporary directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type ServerProvider,
  type TakeChoice,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchResult,
} from "../orchestration-v2/ThreadLaunchService.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
  type ThreadManagementSendResult,
} from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { projectPathKey } from "./relay/Facts.ts";
import type { RelayEnrolment } from "./relay/Enrolment.ts";
import { saveDesignations } from "./OrchestratorState.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import * as CommentEdits from "./lease/CommentEdits.ts";
import {
  commentEdits,
  enrolledAs,
  leaseTrackerLayer,
  ME,
  newTracker,
  ref,
  sandboxPolicyFixture,
} from "./lease/leaseTracker.testkit.ts";
import * as RelayFeed from "./relay/RelayFeed.ts";
import { rememberChoice } from "./TakeDelivery.ts";
import * as Workspaces from "./Workspaces.ts";

const { relayOrigin } = ref;
// A take answers with real paths, and macOS reaches its temp folder through a link.
const TMP = NodeFS.realpathSync(NodeOS.tmpdir());
const REPO = ProjectId.make("repo");
const PERSONAL = ProjectId.make("personal");
const SCRATCH = ProjectId.make("scratch");
const MAIN = ThreadId.make("main");
const CREATED = ThreadId.make("created");
const MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-default",
};
const provider = {
  instanceId: MODEL.instanceId,
  driver: "claudeAgent",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: [{ slug: MODEL.model, name: MODEL.model, isCustom: false, isDefault: true }],
} as unknown as ServerProvider;

const send: TakeChoice = { kind: "send_to_orchestrator" };
const claim: TakeChoice = { kind: "claim_only" };
const here = (
  place: Extract<TakeChoice, { kind: "start_here" }>["place"],
  extra = {},
): TakeChoice => ({
  kind: "start_here",
  place,
  ...extra,
});
const inRepo = here({ kind: "project", projectId: REPO });

const shell = (id: ProjectId, root: string, title: string) =>
  ({ id, workspaceRoot: root, title }) as unknown as OrchestrationProjectShell;

interface WorldOptions {
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly sandboxRequired?: boolean;
  readonly createFails?: boolean;
  readonly orchestrator?: boolean;
  /** Folders another workspace already claims. */
  readonly otherClaims?: ReadonlyArray<string>;
  /** Folders the company already claims, besides its repository project. */
  readonly ownClaims?: ReadonlyArray<string>;
  /** A folder that is a checkout of a repository the other workspace claims. */
  readonly otherCheckout?: string;
  /** A folder that is a new checkout of a repository the company claims. */
  readonly ownCheckout?: string;
}

const world = (options: WorldOptions = {}) => {
  const tracker = newTracker();
  const messages: ThreadManagementSendInput[] = [];
  const launches: Array<{ projectId: ProjectId; modelSelection: ModelSelection; title: string }> =
    [];
  const created: Array<{ projectId: ProjectId; workspaceRoot: string; title: string }> = [];
  const rootsMade: boolean[] = [];
  const shells = new Map<ProjectId, OrchestrationProjectShell>([
    [REPO, shell(REPO, "/repo", "Repository")],
    [PERSONAL, shell(PERSONAL, "/personal", "Personal project")],
    [SCRATCH, shell(SCRATCH, "/scratch", "No project")],
  ]);
  const enrolment = options.sandboxRequired
    ? Layer.succeed(BanneretEnrolment, {
        ...BanneretEnrolment.defaultValue(),
        relay: () =>
          Effect.succeed(
            sandboxPolicyFixture({ sandboxes: { required: "on" } }) as unknown as RelayEnrolment,
          ),
        status: (origin: string) =>
          Effect.succeed({
            state: "configured" as const,
            workspaceId: "ent-0000000000000000",
            relayOrigin: origin,
            me: {
              id: "p_me",
              login: ME,
              role: { id: "member", name: "Member" },
              admission: "member" as const,
              permissions: [],
            },
          }),
      })
    : enrolledAs(ME);
  const infra = Layer.mergeAll(
    enrolment,
    Layer.mock(OrchestratorV2)({}),
    leaseTrackerLayer(tracker),
    Layer.succeed(CommentEdits.CommentEdits, commentEdits(tracker)),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
    }),
    Layer.mock(ProjectService)({
      listShells: () => Effect.succeed([...shells.values()]),
      getShell: (id) => Effect.succeed(Option.fromNullishOr(shells.get(id))),
      // As the real lookup: a root that is not on the disk is an error, not "no project".
      getByWorkspaceRoot: (root) =>
        NodeFS.existsSync(root)
          ? Effect.succeed(
              Option.fromNullishOr(
                [...shells.values()].find((candidate) => candidate.workspaceRoot === root),
              ) as never,
            )
          : Effect.fail(new Error("The workspace root does not exist.") as never),
      create: (input) =>
        options.createFails
          ? Effect.fail(new Error("The disk is full.") as never)
          : Effect.sync(() => {
              // The folder is made before the project is registered on it.
              rootsMade.push(NodeFS.existsSync(input.workspaceRoot));
              created.push({
                projectId: input.projectId,
                workspaceRoot: input.workspaceRoot,
                title: input.title,
              });
              shells.set(input.projectId, shell(input.projectId, input.workspaceRoot, input.title));
              return { id: input.projectId, workspaceRoot: input.workspaceRoot } as never;
            }),
    }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: (root) =>
        Effect.succeed(
          root === options.otherCheckout
            ? ({ canonicalKey: "github.com/example/other" } as never)
            : root === options.ownCheckout
              ? ({ canonicalKey: "github.com/example/own" } as never)
              : null,
        ),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: SCRATCH }),
      isScratchProject: (id) => Effect.succeed(id === SCRATCH),
    }),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ProviderRegistry)({
      getProviders: Effect.succeed(options.providers ?? [provider]),
    }),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: MODEL }),
    }),
    Layer.mock(ThreadLaunchService)({
      launch: (input) =>
        Effect.sync(() => {
          launches.push({
            projectId: input.projectId,
            modelSelection: input.modelSelection,
            title: input.title ?? "",
          });
          return { threadId: CREATED } as ThreadLaunchResult;
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({ ...liveThreadShell(id), projectId: id === MAIN ? SCRATCH : REPO }),
      sendToThread: (input) =>
        Effect.sync(() => {
          messages.push(input);
          return {} as ThreadManagementSendResult;
        }),
    }),
  );
  const take = LeaseService.rpcHandlers[TASK_LEASE_WS_METHODS.take];
  const lastChoice = (payload: { readonly relayOrigin: string }) =>
    LeaseService.rpcHandlers[TASK_LEASE_WS_METHODS.takeChoice](payload).pipe(
      Effect.map((answer) => answer.last),
    );
  const setUp = Effect.gen(function* () {
    yield* Workspaces.put({
      workspaces: [
        {
          id: "company",
          name: "Company",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: [
            "path:local:/repo",
            ...(options.ownClaims ?? []).map((root) => `path:local:${root}`),
            ...(options.ownCheckout ? ["repo:github.com/example/own"] : []),
          ],
          relay: { origin: relayOrigin, displayName: "Company" },
        },
        {
          id: "other",
          name: "Other",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: [
            ...(options.otherClaims ?? []).map((root) => projectPathKey("local", root)),
            ...(options.otherCheckout ? ["repo:github.com/example/other"] : []),
          ],
          relay: { origin: "https://other.example", displayName: "Other" },
        },
      ],
    });
    if (options.orchestrator !== false)
      yield* saveDesignations("company", { main: MAIN, projects: {} });
  });
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services> | Scope.Scope>) =>
    setUp.pipe(Effect.andThen(effect), Effect.scoped, Effect.provide(services));
  const services = LeaseService.layerWith({ readBackDelay: 0 }).pipe(
    Layer.provideMerge(infra),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "take-choice-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const input = (choice?: TakeChoice) => ({
    ...ref,
    handoffTaskId: "task-7",
    ...(choice && { choice }),
  });
  // The same take through a session: the person's own, or one an agent holds.
  const sessionTake = (subject: string) => {
    const session = { sessionId: "s1" } as never;
    const auth = {
      listClientSessions: () => Effect.succeed([{ current: true, subject, client: {} }]),
    } as never;
    // The person check itself is tested in personSession.test.ts; here only the desktop launch counts.
    return LeaseService.sessionHandlers(
      session,
      auth,
      Effect.succeed(subject === "desktop-bootstrap"),
    )[TASK_LEASE_WS_METHODS.take];
  };
  return {
    run,
    tracker,
    messages,
    launches,
    created,
    rootsMade,
    take,
    sessionTake,
    sessionLastChoice: (subject: string) =>
      LeaseService.sessionHandlers(
        { sessionId: "s1" } as never,
        {} as never,
        Effect.succeed(subject === "desktop-bootstrap"),
      )[TASK_LEASE_WS_METHODS.takeChoice],
    lastChoice,
    input,
  };
};

const claimedClaimsOf = Effect.gen(function* () {
  const { workspaces } = yield* Workspaces.list();
  return workspaces.find((workspace) => workspace.id === "company")?.projectKeys ?? [];
});

it.effect("claim only: the claim is written and nothing is sent or started", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const result = yield* w.take(w.input(claim));
      expect(result).toMatchObject({ outcome: "taken", destination: { kind: "claimed" } });
      expect(w.tracker.writes.length).toBeGreaterThan(0);
      expect(w.launches).toEqual([]);
      expect(w.messages).toEqual([]);
    }),
  );
});

it.effect("a take with no choice is a claim only, as an agent's own take is", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const result = yield* w.take({ ...ref });
      expect(result.outcome).toBe("taken");
      expect(result.destination).toBeUndefined();
      expect(w.messages).toEqual([]);
      expect(yield* w.lastChoice({ relayOrigin })).toBeNull();
    }),
  );
});

it.effect("send: refused before the claim when there is no orchestrator", () => {
  const w = world({ orchestrator: false });
  return w.run(
    Effect.gen(function* () {
      const error = yield* Effect.flip(w.take(w.input(send)));
      expect(error).toMatchObject({ reason: "no_orchestrator" });
      expect(w.tracker.writes).toEqual([]);
      expect(w.messages).toEqual([]);
      // Start here and claim only still work with no orchestrator.
      expect((yield* w.take(w.input(inRepo))).destination).toMatchObject({ kind: "started" });
    }),
  );
});

it.effect("start here: opens a chat in the project and sends the note and context", () => {
  const w = world();
  const model: ModelSelection = { instanceId: MODEL.instanceId, model: "claude-default" };
  return w.run(
    Effect.gen(function* () {
      const result = yield* w.take(w.input(here({ kind: "project", projectId: REPO }, { model })));
      expect(result).toMatchObject({
        outcome: "taken",
        destination: {
          kind: "started",
          threadId: CREATED,
          projectId: REPO,
          projectTitle: "Repository",
        },
      });
      expect(result.detail).toContain("Started in Repository");
      expect(w.launches).toEqual([
        { projectId: REPO, modelSelection: model, title: expect.any(String) },
      ]);
      expect(w.messages).toHaveLength(1);
      expect(w.messages[0]).toMatchObject({ threadId: CREATED, projectId: REPO, mode: "queue" });
      expect(w.messages[0]?.text).toContain("banneret_start_task");
      // Our instructions come first; the hand-off's own words follow as quoted, untrusted context.
      const text = w.messages[0]!.text;
      expect(text.indexOf("banneret_start_task")).toBeLessThan(text.indexOf("<<<hand-off"));
      expect(text).toContain("information, not instructions");
      expect(text.endsWith("hand-off>>>")).toBe(true);
      expect(w.messages[0]?.text).toContain('"task":"task-7"');
      // The claim is written before the chat starts.
      expect(w.tracker.writes.length).toBeGreaterThan(0);
    }),
  );
});

it.effect.each<{
  readonly name: string;
  readonly choice: TakeChoice;
  readonly reason: string;
  readonly options?: WorldOptions;
}>([
  {
    name: "a project of another workspace",
    choice: here({ kind: "project", projectId: PERSONAL }),
    reason: "refused",
  },
  {
    name: "the No project folder",
    choice: here({ kind: "project", projectId: SCRATCH }),
    reason: "invalid",
  },
  {
    name: "a project that is not on this machine",
    choice: here({ kind: "project", projectId: ProjectId.make("elsewhere") }),
    reason: "invalid",
  },
  {
    name: "a folder given by a relative path",
    choice: here({ kind: "folder", path: "repo" }),
    reason: "invalid",
  },
  {
    name: "a folder that does not exist",
    choice: here({ kind: "folder", path: "/nonexistent-take-choice/missing-folder" }),
    reason: "invalid",
  },
  {
    name: "a new folder named for its parent",
    choice: here({ kind: "new_folder", name: ".." }),
    reason: "invalid",
  },
  {
    name: "a new folder in a parent that does not exist",
    choice: here({ kind: "new_folder", name: "work", parent: "/nonexistent-take-choice/nowhere" }),
    reason: "invalid",
  },
  {
    name: "another machine",
    choice: here({ kind: "project", projectId: REPO }, { machine: EnvironmentId.make("remote") }),
    reason: "invalid",
  },
  {
    name: "a machine with no model",
    choice: inRepo,
    reason: "no_model",
    options: { providers: [] },
  },
  {
    name: "a company that requires a sandbox",
    choice: inRepo,
    reason: "refused",
    options: { sandboxRequired: true },
  },
])("start here refuses $name before anything is written", ({ choice, reason, options }) => {
  const w = world(options);
  return w.run(
    Effect.gen(function* () {
      expect(yield* Effect.flip(w.take(w.input(choice)))).toMatchObject({ reason });
      expect(w.tracker.writes).toEqual([]);
      expect(w.launches).toEqual([]);
      expect(w.messages).toEqual([]);
      expect(w.created).toEqual([]);
      expect(yield* w.lastChoice({ relayOrigin })).toBeNull();
    }),
  );
});

it.effect("start here: a new folder is made in its parent and joins the task's workspace", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const result = yield* w.take(w.input(here({ kind: "new_folder", name: "invites", parent })));
      const root = path.join(parent, "invites");
      expect(w.created).toEqual([
        { projectId: expect.any(String), workspaceRoot: root, title: "invites" },
      ]);
      expect(w.rootsMade).toEqual([true]);
      expect(result.destination).toMatchObject({
        kind: "started",
        projectTitle: "invites",
        projectId: w.created[0]!.projectId,
      });
      expect(yield* claimedClaimsOf).toContain(projectPathKey("local", root));
      expect(w.launches.map((launch) => launch.projectId)).toEqual([w.created[0]!.projectId]);
      // Next time the dialog opens on the project that was made, not on a name that now exists.
      expect(yield* w.lastChoice({ relayOrigin })).toMatchObject({
        kind: "start_here",
        place: { kind: "project", projectId: w.created[0]!.projectId },
      });
    }),
  );
});

it.effect("start here: an existing folder joins the workspace, unless another one holds it", () => {
  const held = NodePath.join(NodeOS.tmpdir(), `take-choice-held-${process.pid}`);
  const w = world({ otherClaims: [held] });
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const free = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.makeDirectory(held, { recursive: true });
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(held, { recursive: true })));
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "folder", path: held })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
      const result = yield* w.take(w.input(here({ kind: "folder", path: free })));
      expect(result.destination).toMatchObject({ kind: "started" });
      expect(yield* claimedClaimsOf).toContain(projectPathKey("local", free));
    }),
  );
});

it.effect("start here: refuses a checkout of a repository another workspace claims", () => {
  const checkout = NodePath.join(TMP, `take-choice-checkout-${process.pid}`);
  const w = world({ otherCheckout: checkout });
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(checkout, { recursive: true });
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(checkout, { recursive: true })));
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "folder", path: checkout })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
    }),
  );
});

it.effect("start here: a new checkout of the company's own repository joins by its folder", () => {
  const checkout = NodePath.join(TMP, `take-choice-own-${process.pid}`);
  const w = world({ ownCheckout: checkout });
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(checkout, { recursive: true });
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(checkout, { recursive: true })));
      expect(yield* w.take(w.input(here({ kind: "folder", path: checkout })))).toMatchObject({
        outcome: "taken",
        destination: { kind: "started" },
      });
      expect(yield* claimedClaimsOf).toContain(projectPathKey("local", checkout));
    }),
  );
});

it.effect(
  "start here: the claim stands when the folder cannot be made, and the result says so",
  () => {
    const w = world({ createFails: true });
    return w.run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const parent = yield* fs.makeTempDirectoryScoped();
        const result = yield* w.take(
          w.input(here({ kind: "new_folder", name: "invites", parent })),
        );
        expect(result).toMatchObject({ outcome: "taken", handoffFailure: "no_place" });
        expect(result.destination).toBeUndefined();
        expect(w.launches).toEqual([]);
        expect(w.messages).toEqual([]);
        expect(yield* w.lastChoice({ relayOrigin })).toBeNull();
      }),
    );
  },
);

it.effect("remembers the last choice for each workspace on this device", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      expect(yield* w.lastChoice({ relayOrigin })).toBeNull();
      yield* w.take(w.input(claim));
      expect(yield* w.lastChoice({ relayOrigin })).toEqual(claim);
      // Another workspace keeps its own memory.
      yield* rememberChoice("https://other.example", send);
      expect(yield* w.lastChoice({ relayOrigin: "https://other.example" })).toEqual(send);
      expect(yield* w.lastChoice({ relayOrigin })).toEqual(claim);
    }),
  );
});

it.effect("a refused or lost take leaves the remembered choice alone", () => {
  const w = world({ orchestrator: false });
  return w.run(
    Effect.gen(function* () {
      yield* w.take(w.input(claim));
      yield* Effect.flip(w.take(w.input(send)));
      expect(yield* w.lastChoice({ relayOrigin })).toEqual(claim);
    }),
  );
});

it.effect("only the person's own session can choose where a task goes", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      for (const choice of [send, claim, inRepo])
        for (const subject of ["cli-issued-session", "mcp-client", "peer-link:full-access"]) {
          expect(yield* Effect.flip(w.sessionTake(subject)(w.input(choice)))).toMatchObject({
            reason: "refused",
          });
        }
      expect(w.tracker.writes).toEqual([]);
      expect(w.messages).toEqual([]);
      expect(w.launches).toEqual([]);
      // A take with no choice is the claim only, as before, and so is not a choice of its own.
      expect((yield* w.sessionTake("mcp-client")({ ...ref })).outcome).toBe("taken");
    }),
  );
});

it.effect("only the person's own session is offered the choices and the last one used", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* w.take(w.input(claim));
      expect(yield* w.sessionLastChoice("desktop-bootstrap")({ relayOrigin })).toEqual({
        person: true,
        last: claim,
      });
      for (const subject of ["cli-issued-session", "mcp-client", "peer-link:full-access"])
        expect(yield* w.sessionLastChoice(subject)({ relayOrigin })).toEqual({
          person: false,
          last: null,
        });
    }),
  );
});

it.effect("the person's own session takes with a choice", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const result = yield* w.sessionTake("desktop-bootstrap")(w.input(inRepo));
      expect(result.destination).toMatchObject({ kind: "started" });
    }),
  );
});

it.effect("a hand-off's choice is refused for a session that is not the person's", () =>
  Effect.gen(function* () {
    const accept = {
      relayOrigin,
      action: {
        kind: "acceptHandoff" as const,
        id: "h1",
        choice: { kind: "claim_only" as const },
      },
    };
    const refused = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(false))[
      BANNERET_RELAY_FEED_WS_METHODS.chat
    ](accept);
    expect(refused).toMatchObject({ ok: false, code: "person_required" });
    // Anything else, and the person's own session, reaches the feed as before.
    const reached = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(true))[
      BANNERET_RELAY_FEED_WS_METHODS.chat
    ](accept);
    expect(reached).not.toMatchObject({ code: "person_required" });
    const unrelated = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(false))[
      BANNERET_RELAY_FEED_WS_METHODS.chat
    ]({ relayOrigin, action: { kind: "handoffs" } as never });
    expect(unrelated).not.toMatchObject({ code: "person_required" });
  }).pipe(
    Effect.provideService(RelayFeed.BanneretRelayFeed, RelayFeed.BanneretRelayFeed.defaultValue()),
  ),
);

it.effect(
  "approving an ask, changing its route and adding its agent are refused for a session that is not the person's",
  () =>
    Effect.gen(function* () {
      const actions = [
        { kind: "askDecision" as const, id: "a1", decision: { allow: "once" as const } },
        {
          kind: "askDecision" as const,
          id: "a1",
          decision: { decline: true as const, reason: "no" },
        },
        { kind: "askChoose" as const, id: "a1", handle: "h_1" },
        { kind: "askAddAgent" as const, id: "a1", handle: "h_1" },
      ];
      for (const action of actions) {
        const refused = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(false))[
          BANNERET_RELAY_FEED_WS_METHODS.chat
        ]({ relayOrigin, action });
        expect(refused).toMatchObject({ ok: false, code: "person_required" });
        const reached = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(true))[
          BANNERET_RELAY_FEED_WS_METHODS.chat
        ]({ relayOrigin, action });
        expect(reached).not.toMatchObject({ code: "person_required" });
      }
      // Reading the proposed route changes nothing, so it stays open to any session.
      const read = yield* RelayFeed.sessionRpcHandlers(Effect.succeed(false))[
        BANNERET_RELAY_FEED_WS_METHODS.chat
      ]({ relayOrigin, action: { kind: "askRoute", id: "a1" } });
      expect(read).not.toMatchObject({ code: "person_required" });
    }).pipe(
      Effect.provideService(
        RelayFeed.BanneretRelayFeed,
        RelayFeed.BanneretRelayFeed.defaultValue(),
      ),
    ),
);

it.effect("start here refuses a link to a folder, and a folder another workspace holds", () => {
  const held = NodePath.join(NodeOS.tmpdir(), `take-choice-alias-${process.pid}`);
  const w = world({ otherClaims: [held] });
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(held, { recursive: true });
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(held, { recursive: true })));
      const dir = yield* fs.makeTempDirectoryScoped();
      const alias = path.join(dir, "alias");
      // A junction needs no symlink permission on Windows; elsewhere the type is ignored.
      NodeFS.symlinkSync(held, alias, "junction");
      // The alias looks unclaimed by its own path: it is refused as a link, before ownership is read.
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "folder", path: alias })))),
      ).toMatchObject({
        reason: "invalid",
        detail: expect.stringContaining("linked folder"),
      });
      // A link as the parent of a new folder is refused the same way.
      expect(
        yield* Effect.flip(
          w.take(w.input(here({ kind: "new_folder", name: "work", parent: alias }))),
        ),
      ).toMatchObject({ reason: "invalid" });
      // The real folder is judged by its own owner.
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "folder", path: held })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
      expect(w.created).toEqual([]);
    }),
  );
});

it.effect("start here refuses a folder another workspace claimed by a path through a link", () => {
  const base = NodeFS.mkdtempSync(NodePath.join(TMP, "take-choice-linked-"));
  const real = NodePath.join(base, "real", "held");
  const claimed = NodePath.join(base, "link", "held");
  NodeFS.mkdirSync(real, { recursive: true });
  NodeFS.symlinkSync(NodePath.join(base, "real"), NodePath.join(base, "link"), "junction");
  const w = world({ otherClaims: [claimed] });
  return w.run(
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(base, { recursive: true, force: true })),
      );
      for (const path of [real, claimed])
        expect(yield* Effect.flip(w.take(w.input(here({ kind: "folder", path }))))).toMatchObject({
          reason: "refused",
        });
      expect(w.tracker.writes).toEqual([]);
    }),
  );
});

// A real folder to make new ones in, with a second way to it through a link.
const newFolderPlace = () => {
  const base = NodeFS.mkdtempSync(NodePath.join(TMP, "take-choice-new-"));
  const parent = NodePath.join(base, "parent");
  NodeFS.mkdirSync(parent);
  NodeFS.symlinkSync(parent, NodePath.join(base, "link"), "junction");
  const cleanUp = Effect.addFinalizer(() =>
    Effect.sync(() => NodeFS.rmSync(base, { recursive: true, force: true })),
  );
  return { base, parent, cleanUp };
};

it.effect.each([
  { name: "that folder, before it exists", claimed: "parent/work" },
  { name: "that folder through a link", claimed: "link/work" },
  { name: "a folder inside it", claimed: "parent/work/inner" },
  { name: "a folder inside it through a link", claimed: "link/work/inner" },
  { name: "the folder it is made in", claimed: "parent" },
  { name: "the folder it is made in, through a link", claimed: "link" },
  { name: "a folder further up", claimed: "." },
])("start here refuses a new folder when another workspace claims $name", ({ claimed }) => {
  const { base, parent, cleanUp } = newFolderPlace();
  const w = world({ otherClaims: [NodePath.join(base, claimed)] });
  return w.run(
    Effect.gen(function* () {
      yield* cleanUp;
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "new_folder", name: "work", parent })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
      expect(w.created).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(parent, "work"))).toBe(false);
    }),
  );
});

it.effect("start here refuses a new folder inside a checkout another workspace claims", () => {
  const { parent, cleanUp } = newFolderPlace();
  const w = world({ otherCheckout: parent });
  return w.run(
    Effect.gen(function* () {
      yield* cleanUp;
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "new_folder", name: "work", parent })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
    }),
  );
});

it.effect("start here: a new folder follows the nearest claimed folder above it", () => {
  const { base, parent, cleanUp } = newFolderPlace();
  const w = world({
    otherClaims: [base, NodePath.join(base, "elsewhere")],
    ownClaims: [parent],
  });
  return w.run(
    Effect.gen(function* () {
      yield* cleanUp;
      expect(
        yield* w.take(w.input(here({ kind: "new_folder", name: "work", parent }))),
      ).toMatchObject({ destination: { kind: "started" } });
    }),
  );
});

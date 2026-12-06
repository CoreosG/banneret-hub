// @effect-diagnostics nodeBuiltinImport:off - the new folder is made on a real temporary directory.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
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
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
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
import { rememberChoice } from "./TakeDelivery.ts";
import * as Workspaces from "./Workspaces.ts";

const { relayOrigin } = ref;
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
}

const world = (options: WorldOptions = {}) => {
  const tracker = newTracker();
  const messages: ThreadManagementSendInput[] = [];
  const launches: Array<{ projectId: ProjectId; modelSelection: ModelSelection; title: string }> =
    [];
  const created: Array<{ projectId: ProjectId; workspaceRoot: string; title: string }> = [];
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
      getByWorkspaceRoot: (root) =>
        Effect.succeed(
          Option.fromNullishOr(
            [...shells.values()].find((candidate) => candidate.workspaceRoot === root),
          ) as never,
        ),
      create: (input) =>
        options.createFails
          ? Effect.fail(new Error("The disk is full.") as never)
          : Effect.sync(() => {
              created.push({
                projectId: input.projectId,
                workspaceRoot: input.workspaceRoot,
                title: input.title,
              });
              shells.set(input.projectId, shell(input.projectId, input.workspaceRoot, input.title));
              return { id: input.projectId, workspaceRoot: input.workspaceRoot } as never;
            }),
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
  const lastChoice = LeaseService.rpcHandlers[TASK_LEASE_WS_METHODS.takeChoice];
  const setUp = Effect.gen(function* () {
    yield* Workspaces.put({
      workspaces: [
        {
          id: "company",
          name: "Company",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: ["path:local:/repo"],
          relay: { origin: relayOrigin, displayName: "Company" },
        },
        {
          id: "other",
          name: "Other",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: (options.otherClaims ?? []).map((root) => `path:local:${root}`),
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
  return { run, tracker, messages, launches, created, take, lastChoice, input };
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
    choice: here({ kind: "folder", path: "/var/tmp/hub-take-options/missing-folder" }),
    reason: "invalid",
  },
  {
    name: "a new folder named for its parent",
    choice: here({ kind: "new_folder", name: ".." }),
    reason: "invalid",
  },
  {
    name: "a new folder in a parent that does not exist",
    choice: here({ kind: "new_folder", name: "work", parent: "/var/tmp/hub-take-options/nowhere" }),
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
      const parent = yield* fs.makeTempDirectoryScoped({ directory: "/var/tmp/hub-take-options" });
      const result = yield* w.take(w.input(here({ kind: "new_folder", name: "invites", parent })));
      const root = path.join(parent, "invites");
      expect(w.created).toEqual([
        { projectId: expect.any(String), workspaceRoot: root, title: "invites" },
      ]);
      expect(result.destination).toMatchObject({
        kind: "started",
        projectTitle: "invites",
        projectId: w.created[0]!.projectId,
      });
      expect(yield* claimedClaimsOf).toContain(`path:local:${root}`);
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
  const w = world({ otherClaims: ["/var/tmp/hub-take-options/held"] });
  return w.run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const free = yield* fs.makeTempDirectoryScoped({ directory: "/var/tmp/hub-take-options" });
      const held = "/var/tmp/hub-take-options/held";
      yield* fs.makeDirectory(held, { recursive: true });
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(held, { recursive: true })));
      expect(
        yield* Effect.flip(w.take(w.input(here({ kind: "folder", path: held })))),
      ).toMatchObject({ reason: "refused" });
      expect(w.tracker.writes).toEqual([]);
      const result = yield* w.take(w.input(here({ kind: "folder", path: free })));
      expect(result.destination).toMatchObject({ kind: "started" });
      expect(yield* claimedClaimsOf).toContain(`path:local:${free}`);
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
        const parent = yield* fs.makeTempDirectoryScoped({
          directory: "/var/tmp/hub-take-options",
        });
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

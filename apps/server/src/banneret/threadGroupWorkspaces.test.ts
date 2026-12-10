import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { groupForwarding, makeThreadGroups } from "./threadGroupWorkspaces.ts";
import * as Workspaces from "./Workspaces.ts";

const here = EnvironmentId.make("local");
const companyApp = ProjectId.make("company-app");
const personalApp = ProjectId.make("personal-app");
const companyGroup: ThreadGroup = { id: "company-group", name: "Release" };
const personalGroup: ThreadGroup = { id: "personal-group", name: "Garden" };
const movedGroup: ThreadGroup = { id: "moved-group", name: "Errands" };

const project = (id: ProjectId, workspaceRoot: string) =>
  ({ id, title: id, workspaceRoot, deletedAt: null }) as unknown as OrchestrationProjectShell;
const projects = [project(companyApp, "/company/app"), project(personalApp, "/me/app")];

const thread = (name: string, projectId: ProjectId, group?: ThreadGroup) =>
  ({
    ...liveThreadShell(ThreadId.make(name)),
    projectId,
    ...(group ? { group } : {}),
  }) satisfies OrchestrationV2ThreadShell;

const threads = [
  thread("company-member", companyApp, companyGroup),
  thread("company-free", companyApp),
  thread("personal-member", personalApp, personalGroup),
  thread("personal-free", personalApp),
  // A thread just moved into the company, still carrying the group it had in Default.
  thread("left-behind", personalApp, movedGroup),
  thread("moved", companyApp, movedGroup),
];
const shellOf = (id: string) => threads.find((candidate) => candidate.id === id) ?? null;

function world({ workspaces = true } = {}) {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const dispatch = (command: OrchestrationV2ServerCommand) =>
    Effect.sync(() => {
      dispatched.push(command);
      return { sequence: dispatched.length };
    });
  const services = Layer.mergeAll(
    Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(here) }),
    Layer.mock(ProjectService)({
      listShells: () => Effect.succeed(projects),
      getShell: (id) =>
        Effect.succeed(Option.fromNullishOr(projects.find((candidate) => candidate.id === id))),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(shellOf(id)),
      dispatch: dispatch as never,
    }),
  ).pipe(
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "thread-groups-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  const seed = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const { id, projectId, group } of threads)
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
          interaction_mode, created_at, updated_at, payload_json
        ) VALUES (
          ${id}, ${projectId}, ${id}, 'codex', 'codex', 'full-access', 'default',
          '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z',
          ${JSON.stringify(group ? { group } : {})}
        )
      `;
    if (workspaces)
      yield* Workspaces.put({
        workspaces: [
          {
            id: "ent-0000000000000000",
            name: "Company",
            kind: "enterprise",
            updatedAt: "2026-12-10T00:00:00Z",
            projectKeys: ["path:local:/company/app"],
          },
        ],
      });
  });
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services>>) =>
    seed.pipe(Effect.andThen(effect), Effect.provide(services));
  return { run, dispatch, dispatched };
}

const set = (threadId: string, group: ThreadGroup | null): OrchestrationV2ServerCommand => ({
  type: "thread.group.set",
  commandId: CommandId.make(`set:${threadId}`),
  threadId: ThreadId.make(threadId),
  group,
});

const create = (projectId: ProjectId, group: ThreadGroup) =>
  ({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId: ThreadId.make("new"),
    projectId,
    group,
  }) as unknown as OrchestrationV2ServerCommand;

const link = {
  environmentId: here,
  client: { sessionId: "session", label: "Laptop", access: "full-access", linked: true },
} as unknown as McpInvocationScope;

const agent = (threadId: string) =>
  ({
    environmentId: here,
    thread: { threadId: ThreadId.make(threadId) },
  }) as unknown as McpInvocationScope;

describe("thread groups and workspaces", () => {
  it.effect("joins a thread only to a group of its own workspace", () => {
    const { run, dispatch, dispatched } = world();
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        yield* groups.guard(set("company-free", companyGroup), dispatch);
        yield* groups.guard(set("personal-free", personalGroup), dispatch);
        const refused = yield* Effect.flip(
          groups.guard(set("personal-free", companyGroup), dispatch),
        );
        expect(refused._tag).toBe("OrchestratorDispatchError");
        yield* Effect.flip(groups.guard(set("company-free", personalGroup), dispatch));
        // Leaving a group is always allowed.
        yield* groups.guard(set("moved", null), dispatch);
        expect(dispatched.map((command) => command.commandId)).toEqual([
          "set:company-free",
          "set:personal-free",
          "set:moved",
        ]);
      }),
    );
  });

  it.effect("starts a thread ungrouped rather than in another workspace's group", () => {
    const { run, dispatch, dispatched } = world();
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        yield* groups.guard(create(companyApp, personalGroup), dispatch);
        yield* groups.guard(create(companyApp, companyGroup), dispatch);
        expect(dispatched.map((command) => ("group" in command ? command.group : null))).toEqual([
          null,
          companyGroup,
        ]);
      }),
    );
  });

  it.effect("leaves upstream's groups alone with no workspace set up", () => {
    const { run, dispatch, dispatched } = world({ workspaces: false });
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        yield* groups.guard(set("personal-free", companyGroup), dispatch);
        yield* groups.guard(create(companyApp, personalGroup), dispatch);
        expect(dispatched).toHaveLength(2);
        expect(dispatched[1]).toMatchObject({ group: personalGroup });
        const all = threads.filter((candidate) => candidate.group);
        expect(yield* groups.hideForeignGroups(link, all)).toEqual(all);
      }),
    );
  });

  it.effect("takes a moved thread out of the group it left behind", () => {
    const { run, dispatched } = world();
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        yield* groups.leaveForeignGroup(ThreadId.make("company-member"));
        expect(dispatched).toEqual([]);
        yield* groups.leaveForeignGroup(ThreadId.make("moved"));
        expect(dispatched).toMatchObject([
          { type: "thread.group.set", threadId: "moved", group: null },
        ]);
      }),
    );
  });

  it.effect("lets a linked machine group Default threads only", () => {
    const { run, dispatch, dispatched } = world();
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        const fromLink = (command: OrchestrationV2ServerCommand) =>
          groups.guard(command, dispatch).pipe(Effect.provideService(McpInvocationContext, link));
        yield* fromLink(set("personal-free", { id: "new-group", name: "New" }));
        yield* Effect.flip(fromLink(set("company-free", { id: "other-group", name: "Other" })));
        expect(dispatched.map((command) => command.commandId)).toEqual(["set:personal-free"]);
      }),
    );
  });

  it.effect("shows a group only to callers in its workspace", () => {
    const { run } = world();
    return run(
      Effect.gen(function* () {
        const groups = yield* makeThreadGroups;
        const members = [shellOf("company-member")!, shellOf("personal-member")!];
        const visible = (caller: McpInvocationScope) =>
          groups
            .hideForeignGroups(caller, members)
            .pipe(Effect.map((shells) => shells.map((shell) => shell.group?.id ?? null)));
        expect(yield* visible(agent("company-free"))).toEqual(["company-group", null]);
        expect(yield* visible(agent("personal-free"))).toEqual([null, "personal-group"]);
        expect(yield* visible(link)).toEqual([null, "personal-group"]);
      }),
    );
  });

  it.effect("sends a group to a linked machine only from the Default workspace", () => {
    const { run } = world();
    const sent: Array<string> = [];
    const inner = Layer.succeed(PeerForwarding, {
      call: ((scope: McpInvocationScope) =>
        Effect.sync(() => {
          sent.push(scope.thread!.threadId);
          return {};
        })) as never,
    } as unknown as PeerForwarding["Service"]);
    return run(
      Effect.gen(function* () {
        const forwarding = yield* PeerForwarding;
        const send = (threadId: string) =>
          forwarding.call(
            agent(threadId),
            ThreadToolkit.tools.t3_thread_group,
            EnvironmentId.make("remote"),
            { threadId: ThreadId.make("there"), action: "group", group: personalGroup },
          );
        yield* send("personal-free");
        yield* Effect.flip(send("company-free"));
        expect(sent).toEqual(["personal-free"]);
      }).pipe(Effect.provide(groupForwarding.pipe(Layer.provide(inner)))),
    );
  });
});

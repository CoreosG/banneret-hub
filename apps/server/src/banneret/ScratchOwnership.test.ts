import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  EventId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { authorizeScratchLaunch, makeScratchCreation } from "./scratchCreation.ts";
import { readScratchOwners, recordScratchOwner } from "./ScratchOwnership.ts";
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
  Layer.provideMerge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(id === scratch),
    }),
  ),
);

it.effect("archives unreadable scratch ownership and starts fresh on the next write", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(yield* workspacesFilePath);
    const file = path.join(dir, "scratch-owners.json");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(file, "{broken");
    expect(yield* readScratchOwners).toEqual({});
    const corrupt = (yield* fs.readDirectory(dir)).find((name) =>
      name.startsWith("scratch-owners.json.corrupt-"),
    );
    expect(corrupt).toBeDefined();
    expect(yield* fs.readFileString(path.join(dir, corrupt!))).toBe("{broken");
    expect(yield* fs.exists(file)).toBe(false);
    yield* recordScratchOwner(companyThread, company.id);
    expect(JSON.parse(yield* fs.readFileString(file))).toEqual({ [companyThread]: company.id });
  }).pipe(Effect.provide(testLayer)),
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

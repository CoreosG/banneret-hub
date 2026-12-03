import * as NodePath from "@effect/platform-node/NodePath";
import {
  AuthEnvironmentMaintainScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  OrchestrationV2ThreadLaunchError,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../config.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { readScratchOwners, recordScratchOwner } from "./ScratchOwnership.ts";
import { readForMemory } from "./Workspaces.ts";

const LaunchWorkspace = Context.Reference<string | undefined>("Banneret/ScratchLaunchWorkspace", {
  defaultValue: () => undefined,
});

export const withScratchWorkspace =
  (workspaceId: string | undefined) =>
  <A, E, R>(launch: Effect.Effect<A, E, R>) =>
    workspaceId === undefined
      ? launch
      : launch.pipe(Effect.provideService(LaunchWorkspace, workspaceId));

export const authorizeScratchLaunch =
  (
    session: Pick<AuthenticatedSession, "scopes">,
    input: OrchestrationV2ThreadLaunchInput,
    threads: Pick<ThreadManagementService["Service"], "getThreadShell">,
    folders: Pick<ManagedProjectFolders["Service"], "isScratchProject">,
  ) =>
  <A, E, R>(launch: Effect.Effect<A, E, R>) => {
    const workspaceId = input.scratchWorkspaceId;
    if (workspaceId === undefined) return launch;
    const refused = () =>
      new OrchestrationV2ThreadLaunchError({
        commandId: input.commandId,
        projectId: input.projectId,
        message: "This session cannot create that No project thread in the requested workspace.",
      });
    return Effect.gen(function* () {
      if (
        !session.scopes.includes(AuthEnvironmentMaintainScope) ||
        input.reuseExistingThread ||
        !(yield* folders.isScratchProject(input.projectId))
      )
        return yield* refused();
      const workspace = (yield* readForMemory.pipe(Effect.mapError(refused))).find(
        (candidate) => candidate.id === workspaceId && !candidate.deleted,
      );
      if (!workspace) return yield* refused();
      if (workspace.kind === "enterprise") {
        if (!workspace.relay) return yield* refused();
        const enrolment = yield* (yield* BanneretEnrolment).status(workspace.relay.origin);
        if (enrolment.state !== "configured" || enrolment.workspaceId !== workspace.id)
          return yield* refused();
      }
      if (input.threadId !== undefined) {
        const owners = yield* readScratchOwners;
        const assigned = Object.hasOwn(owners, input.threadId) ? owners[input.threadId] : undefined;
        const existing = yield* threads
          .getThreadShell(input.threadId)
          .pipe(Effect.mapError(refused));
        // A retry may recover its original launch. The request cannot change an existing owner.
        if ((assigned !== undefined || existing !== null) && assigned !== workspaceId)
          return yield* refused();
      }
      return yield* launch.pipe(withScratchWorkspace(workspaceId));
    });
  };

export const scratchWorkspaceForMcpLaunch = Effect.fn("Banneret.scratchWorkspaceForMcpLaunch")(
  function* (
    caller: { readonly id: ThreadId; readonly projectId: ProjectId } | undefined,
    environmentId: EnvironmentId,
    target: ProjectId,
  ) {
    if (!caller || !(yield* (yield* ManagedProjectFolders).isScratchProject(target)))
      return undefined;
    return (yield* threadWorkspace(caller.id, caller.projectId, environmentId).pipe(
      Effect.provide(NodePath.layer),
    ))?.owner?.id;
  },
);

export const makeScratchLaunch = Effect.fn("Banneret.makeScratchLaunch")(function* (
  session: Pick<AuthenticatedSession, "scopes">,
) {
  const threads = yield* ThreadManagementService;
  const folders = yield* ManagedProjectFolders;
  const enrolment = yield* BanneretEnrolment;
  const state = (yield* Effect.context<Effect.Services<typeof readForMemory>>()).pipe(
    Context.add(BanneretEnrolment, enrolment),
  );
  return (input: OrchestrationV2ThreadLaunchInput) =>
    <A, E, R>(launch: Effect.Effect<A, E, R>) =>
      authorizeScratchLaunch(
        session,
        input,
        threads,
        folders,
      )(launch).pipe(Effect.provideContext(state));
});

/** Apply the ownership tag before any creation event is stored or emitted. */
export const makeScratchCreation = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path))
    return (_events: ReadonlyArray<OrchestrationV2DomainEvent>) => Effect.void;
  const state = Context.make(ServerConfig, config.value).pipe(
    Context.add(FileSystem.FileSystem, fs.value),
    Context.add(Path.Path, path.value),
  );
  return Effect.fn("ScratchOwnership.beforeThreadCreation")(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    const created = events.filter((event) => event.type === "thread.created");
    if (created.length === 0) return;
    const requested = yield* LaunchWorkspace;
    const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
    const owners = yield* readScratchOwners.pipe(Effect.provideContext(state));
    for (const { payload: thread } of created) {
      const parent =
        thread.lineage.parentThreadId ??
        (thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : undefined) ??
        caller?.thread?.threadId;
      const owner =
        requested ?? (parent && Object.hasOwn(owners, parent) ? owners[parent] : undefined);
      if (owner !== undefined)
        yield* recordScratchOwner(thread.id, owner, true).pipe(Effect.provideContext(state));
    }
  });
});

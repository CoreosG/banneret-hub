import {
  AuthEnvironmentMaintainScope,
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
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { readScratchOwners, recordScratchOwner } from "./ScratchOwnership.ts";
import { readForMemory } from "./Workspaces.ts";

const LaunchWorkspace = Context.Reference<string | undefined>("Banneret/ScratchLaunchWorkspace", {
  defaultValue: () => undefined,
});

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
        !(yield* folders.isScratchProject(input.projectId)) ||
        !(yield* readForMemory.pipe(Effect.mapError(refused))).some(
          (workspace) => workspace.id === workspaceId && !workspace.deleted,
        )
      )
        return yield* refused();
      if (
        input.threadId !== undefined &&
        (yield* threads.getThreadShell(input.threadId).pipe(Effect.mapError(refused))) !== null
      ) {
        // A retry may recover its original launch. The request cannot change an existing thread's owner.
        const owners = yield* readScratchOwners;
        if (owners[input.threadId] !== workspaceId) return yield* refused();
      }
      return yield* launch.pipe(Effect.provideService(LaunchWorkspace, workspaceId));
    });
  };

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
        yield* recordScratchOwner(thread.id, owner).pipe(Effect.provideContext(state));
    }
  });
});

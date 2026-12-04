import * as NodePath from "@effect/platform-node/NodePath";
import { recordDispatchingTurn } from "./dispatchingTurns.ts";
import {
  AuthEnvironmentMaintainScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  OrchestrationV2ThreadLaunchError,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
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
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import {
  readScratchOwners,
  readScratchWorkspaceId,
  recordScratchOwner,
} from "./ScratchOwnership.ts";
import { readForMemory } from "./Workspaces.ts";

const LaunchWorkspace = Context.Reference<string | null | undefined>(
  "Banneret/ScratchLaunchWorkspace",
  {
    defaultValue: () => undefined,
  },
);

export const withScratchWorkspace =
  (workspaceId: string | null) =>
  <A, E, R>(launch: Effect.Effect<A, E, R>) =>
    launch.pipe(Effect.provideService(LaunchWorkspace, workspaceId));

const scratchState = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path)) return undefined;
  return Context.make(ServerConfig, config.value).pipe(
    Context.add(FileSystem.FileSystem, fs.value),
    Context.add(Path.Path, path.value),
  );
});

/** Resolve the same-project destination for forks and agent creates, unless their caller already chose it. */
export const makeScratchCommandOwnership = Effect.fn("Banneret.makeScratchCommandOwnership")(
  function* (getThreadShell: ThreadManagementService["Service"]["getThreadShell"]) {
    const state = yield* scratchState;
    const folders = yield* Effect.serviceOption(ManagedProjectFolders);
    const scratchOwned =
      (command: OrchestrationV2ServerCommand) =>
      <A, E, R>(operation: Effect.Effect<A, E, R>) => {
        if ((command.type !== "thread.fork" && command.type !== "thread.create") || !state)
          return operation;
        return Effect.gen(function* () {
          const requested = yield* LaunchWorkspace;
          if (requested !== undefined) return yield* operation;
          const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
          const sourceId =
            command.type === "thread.fork" ? command.sourceThreadId : caller?.thread?.threadId;
          const source = sourceId
            ? yield* getThreadShell(sourceId).pipe(Effect.orElseSucceed(() => null))
            : null;
          const destination =
            command.type === "thread.create" ? command.projectId : source?.projectId;
          if (
            destination &&
            Option.isSome(folders) &&
            !(yield* folders.value.isScratchProject(destination))
          )
            return yield* operation.pipe(withScratchWorkspace(null));
          if (!sourceId) return yield* operation.pipe(withScratchWorkspace(null));
          // Unknown ownership refuses the command rather than placing the thread in Personal.
          const owner = yield* readScratchWorkspaceId(sourceId).pipe(
            Effect.provideContext(state),
            Effect.mapError(
              (cause) =>
                new OrchestratorCommandRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
            ),
          );
          return yield* operation.pipe(withScratchWorkspace(owner ?? "personal"));
        });
      };
    // Every dispatch passes here, so an agent's send also records its sending turn first.
    return (command: OrchestrationV2ServerCommand) =>
      <A, E, R>(operation: Effect.Effect<A, E, R>) =>
        Effect.andThen(
          recordDispatchingTurn(command, getThreadShell),
          scratchOwned(command)(operation),
        );
  },
);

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
        (workspaceId !== "personal" && !session.scopes.includes(AuthEnvironmentMaintainScope)) ||
        input.reuseExistingThread ||
        !(yield* folders.isScratchProject(input.projectId))
      )
        return yield* refused();
      const workspace = (yield* readForMemory.pipe(Effect.mapError(refused))).find(
        (candidate) => candidate.id === workspaceId && !candidate.deleted,
      );
      if (!workspace && workspaceId !== "personal") return yield* refused();
      if (workspace?.kind === "enterprise") {
        if (!workspace.relay) return yield* refused();
        const enrolment = yield* (yield* BanneretEnrolment).status(workspace.relay.origin);
        if (enrolment.state !== "configured" || enrolment.workspaceId !== workspace.id)
          return yield* refused();
      }
      if (input.threadId !== undefined) {
        const owners = yield* readScratchOwners.pipe(Effect.mapError(refused));
        const assigned = Object.hasOwn(owners, input.threadId) ? owners[input.threadId] : undefined;
        const existing = yield* threads
          .getThreadShell(input.threadId)
          .pipe(Effect.mapError(refused));
        // A retry may recover its original launch. The request cannot change an existing owner.
        if (
          (assigned !== undefined || existing !== null) &&
          (assigned ?? "personal") !== workspaceId
        )
          return yield* refused();
      }
      return yield* launch.pipe(withScratchWorkspace(workspaceId));
    });
  };

/** The home, or an earlier root the server flags (see projectShellViews): both take No project launches. */
export const flaggedScratch = Effect.gen(function* () {
  const folders = yield* ManagedProjectFolders;
  const projects = yield* ProjectService;
  return {
    isScratchProject: (projectId: ProjectId) =>
      folders.isScratchProject(projectId).pipe(
        Effect.flatMap((home) =>
          home
            ? Effect.succeed(true)
            : projects.getShell(projectId).pipe(
                Effect.map(Option.exists((project) => project.legacyScratch === true)),
                Effect.orElseSucceed(() => false),
              ),
        ),
      ),
  };
});

export const scratchWorkspaceForMcpLaunch = Effect.fn("Banneret.scratchWorkspaceForMcpLaunch")(
  function* (
    caller: { readonly id: ThreadId; readonly projectId: ProjectId } | undefined,
    environmentId: EnvironmentId,
    target: ProjectId,
  ) {
    if (!(yield* (yield* flaggedScratch).isScratchProject(target))) return null;
    if (!caller) return "personal";
    return (
      (yield* threadWorkspace(caller.id, caller.projectId, environmentId).pipe(
        Effect.provide(NodePath.layer),
      ))?.owner?.id ?? "personal"
    );
  },
);

export const makeScratchLaunch = Effect.fn("Banneret.makeScratchLaunch")(function* (
  session: Pick<AuthenticatedSession, "scopes">,
) {
  const threads = yield* ThreadManagementService;
  const folders = yield* flaggedScratch;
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
  const state = yield* scratchState;
  if (!state) return (_events: ReadonlyArray<OrchestrationV2DomainEvent>) => Effect.void;
  return Effect.fn("ScratchOwnership.beforeThreadCreation")(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    const created = events.filter((event) => event.type === "thread.created");
    if (created.length === 0) return;
    const requested = yield* LaunchWorkspace;
    if (requested === null) return;
    if (requested !== undefined) {
      for (const { payload: thread } of created)
        yield* recordScratchOwner(thread.id, requested, true).pipe(Effect.provideContext(state));
      return;
    }
    const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
    const owners = yield* readScratchOwners.pipe(Effect.provideContext(state));
    for (const { payload: thread } of created) {
      const parent =
        thread.lineage.parentThreadId ??
        (thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : undefined) ??
        caller?.thread?.threadId;
      const owner =
        (parent && Object.hasOwn(owners, parent) ? owners[parent] : undefined) ?? "personal";
      if (owner !== "personal")
        yield* recordScratchOwner(thread.id, owner, true).pipe(Effect.provideContext(state));
    }
  });
});

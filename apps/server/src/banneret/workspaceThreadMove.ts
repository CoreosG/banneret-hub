import {
  allBoardCards,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  BanneretThreadMoveError,
  CommandId,
  ProjectId,
  type BanneretWorkspace,
  type OrchestrationV2ThreadShell,
  type ThreadMoveInput,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Path from "effect/Path";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { featureEnabled } from "./Features.ts";
import { PERSONAL_KEY } from "./OrchestratorScope.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretRelayFeed } from "./relay/RelayFeed.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { ownerOf, ownersByKey, projectPathKey, type FactsProject } from "./relay/Facts.ts";
import { readForMemory, withProjectFolderClaim, workspacesFilePath } from "./Workspaces.ts";
import { isScratchThread } from "./scratchThread.ts";

export type MoveSession = Pick<AuthenticatedSession, "scopes">;

/**
 * A folder project a move is creating, by thread. Each move makes a project id of its own and records
 * it before the project exists, so a later try adopts only the project this move made.
 */
const PendingMoves = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({ workspaceId: Schema.String, projectId: Schema.String }),
  ),
);
const encodePendingMoves = Schema.encodeEffect(PendingMoves);
const decodePendingMoves = Schema.decodeEffect(PendingMoves);
const pendingFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "thread-workspace-moves.json");
});
const readPendingMoves = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(yield* pendingFile).pipe(
    Effect.flatMap(decodePendingMoves),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed({} as typeof PendingMoves.Type),
    ),
  );
});
const writePendingMoves = Effect.fn("BanneretThreadMove.writePending")(function* (
  update: (moves: typeof PendingMoves.Type) => typeof PendingMoves.Type,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* pendingFile;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(
    `${file}.new`,
    yield* encodePendingMoves(update(yield* readPendingMoves)),
  );
  yield* fs.rename(`${file}.new`, file);
}, Effect.uninterruptible);
/** The move committed, or ended without its project: nothing is left to recover. */
export const clearPendingMove = (threadId: string) =>
  readPendingMoves.pipe(
    Effect.flatMap((moves) =>
      Object.hasOwn(moves, threadId)
        ? writePendingMoves(({ [threadId]: _, ...rest }) => rest)
        : Effect.void,
    ),
  );

const refused = (message: string) => new BanneretThreadMoveError({ message });
const denied = () => refused("This session cannot move threads between those workspaces.");
const unreadable = () =>
  refused(
    "This machine's workspace records (workspaces.json or scratch-owners.json) could not be read. Repair them before moving threads.",
  );

export const authorizeWorkspaceTransfer = Effect.fn("BanneretThreadMove.authorize")(function* (
  thread: OrchestrationV2ThreadShell,
  input: ThreadMoveInput,
  session?: MoveSession,
  scratchWorkspace?: string,
) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const destination = input.destinationWorkspace;
  if (destination && destination.environmentId !== environmentId)
    return yield* refused("Different machine");
  const enrichment = Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService));
  const resolveIdentity = enrichment?.readRepositoryIdentity;
  const source = yield* threadWorkspace(
    thread.id,
    thread.projectId,
    environmentId,
    resolveIdentity,
  ).pipe(Effect.mapError(unreadable));
  if (!source) return yield* denied();
  const workspaces = yield* readForMemory;
  const projects = yield* ProjectService;
  let target = source.owner;
  if (destination || scratchWorkspace !== undefined) {
    if (input.projectId !== null) return yield* refused("Choose a workspace or a project.");
    const workspaceId = destination?.workspaceId ?? scratchWorkspace;
    target = workspaces.find((workspace) => workspace.id === workspaceId && !workspace.deleted);
    if (!target && workspaceId !== PERSONAL_KEY) return yield* denied();
  } else if (input.projectId !== null) {
    const project = yield* projects.getShell(input.projectId);
    if (Option.isNone(project)) return yield* refused("That project no longer exists.");
    if (
      !project.value.legacyScratch &&
      !(yield* (yield* ManagedProjectFolders).isScratchProject(input.projectId))
    ) {
      const repositoryIdentity = resolveIdentity
        ? yield* resolveIdentity(project.value.workspaceRoot)
        : project.value.repositoryIdentity;
      const owner = ownerOf(
        ownersByKey(workspaces),
        { ...project.value, repositoryIdentity },
        environmentId,
      );
      if (owner === null) return yield* denied();
      target = owner;
    }
  }
  if (
    source.owner?.id !== target?.id &&
    (!session?.scopes.includes(AuthEnvironmentMaintainScope) ||
      !session.scopes.includes(AuthOrchestrationOperateScope))
  ) {
    return yield* denied();
  }
  for (const workspace of new Set([source.owner, target])) {
    if (workspace?.kind === "enterprise") {
      if (!workspace.relay) return yield* denied();
      const enrolment = yield* (yield* BanneretEnrolment).status(workspace.relay.origin);
      if (
        enrolment.state !== "configured" ||
        enrolment.workspaceId !== workspace.id ||
        enrolment.me?.admission !== "member"
      )
        return yield* denied();
      if (workspace.id === source.owner?.id && thread.issues?.length) {
        const login = enrolment.me.login.toLowerCase();
        const feed = yield* BanneretRelayFeed;
        const snapshot = Option.getOrUndefined(
          yield* Stream.runHead(feed.events(workspace.relay.origin)),
        );
        const linked = allBoardCards(snapshot?.board?.value).find(
          ({ task, lease }) =>
            lease &&
            lease.holder.login.toLowerCase() === login &&
            lease.state !== "expired" &&
            thread.issues?.some(
              (issue) =>
                issue.host === task.ref.host &&
                issue.scope === task.ref.scope &&
                issue.key === task.ref.key,
            ),
        );
        if (linked) return yield* refused("Release the task first");
      }
    }
    if (!(yield* featureEnabled("threadTransfer", workspace?.relay?.origin, workspace?.id)))
      return yield* new BanneretThreadMoveError({
        code: "feature_unavailable",
        message: "Move and copy threads is off in one of these workspaces.",
      });
  }
  return { environmentId, source, target, workspaces, resolveIdentity };
});

export const workspaceDestination = Effect.fn("BanneretThreadMove.workspaceDestination")(function* (
  thread: OrchestrationV2ThreadShell,
  input: ThreadMoveInput,
  session?: MoveSession,
) {
  const { environmentId, source, target, workspaces, resolveIdentity } =
    yield* authorizeWorkspaceTransfer(thread, input, session);
  const projects = yield* ProjectService;
  const workspaceId = target?.id ?? PERSONAL_KEY;
  if ((source.owner?.id ?? PERSONAL_KEY) === workspaceId) {
    return { kind: "current", workspaceId, projectId: thread.projectId } as const;
  }
  // A No project thread, in the home or an earlier root, changes owner only: never a project.
  if (source.scratch || (yield* isScratchThread(thread))) {
    return { kind: "scratch", workspaceId, projectId: thread.projectId } as const;
  }
  const folder = thread.worktreePath ?? source.root;
  const existing = yield* projects.getByWorkspaceRoot(folder);
  const scopeFolder = (
    candidate: FactsProject,
    all: readonly BanneretWorkspace[],
    allowUnclaimed: boolean,
  ) => {
    const owner = ownerOf(ownersByKey(all), candidate, environmentId);
    if (owner === null)
      return Effect.fail(refused("This folder has conflicting workspace owners."));
    if ((owner?.id ?? PERSONAL_KEY) === workspaceId || (!owner && allowUnclaimed))
      return Effect.void;
    return Effect.fail(
      refused(`This folder belongs to ${owner?.name ?? "Personal"}; move the project instead.`),
    );
  };
  const projectKey = projectPathKey(environmentId, folder);
  const existingProject = Option.getOrUndefined(existing);
  if (!resolveIdentity && !existingProject)
    return yield* refused("Project creation is unavailable.");
  const repositoryIdentity = resolveIdentity
    ? yield* resolveIdentity(folder)
    : (existingProject?.repositoryIdentity ?? null);
  const pending = (yield* readPendingMoves.pipe(
    Effect.orElseSucceed((): typeof PendingMoves.Type => ({})),
  ))[thread.id];
  const random = yield* SecureRandom.SecureRandom;
  const projectId =
    pending?.workspaceId === workspaceId
      ? ProjectId.make(pending.projectId)
      : ProjectId.make(`workspace-folder:${yield* random.uuidV4()}`);
  const candidate = { id: projectId, workspaceRoot: folder, repositoryIdentity };
  // Only the project this move made, still holding no other thread, is this move's to finish.
  const recover =
    existingProject?.id === projectId &&
    (yield* Effect.serviceOption(OrchestratorV2).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.flatMap((engine) => engine.listActiveThreads(projectId)),
      Effect.map((threads) => threads.every((entry) => entry.id === thread.id)),
      Effect.orElseSucceed(() => false),
    ));
  if (pending && existingProject && !recover)
    yield* clearPendingMove(thread.id).pipe(Effect.ignore);
  yield* scopeFolder(candidate, workspaces, !existingProject || recover);
  if (existingProject) {
    const shell = yield* projects.getShell(existingProject.id);
    if (
      Option.isNone(shell) ||
      shell.value.legacyScratch ||
      (yield* (yield* ManagedProjectFolders).isScratchProject(existingProject.id))
    ) {
      return yield* refused("Choose a project folder.");
    }
    if (existingProject.workspaceRoot !== folder)
      return yield* refused("Open the folder by its saved project path first.");
    if (existingProject.archivedAt) return yield* refused("Archived project");
    if (!recover || !target || ownerOf(ownersByKey(workspaces), candidate, environmentId)) {
      return { kind: "project", workspaceId, projectId: existingProject.id } as const;
    }
  }

  const path = yield* Path.Path;
  if (path.resolve(folder.trim()) !== folder)
    return yield* refused("Open the folder by its saved project path first.");
  const readFolder = Effect.suspend(() => projects.getByWorkspaceRoot(folder));
  return {
    kind: "create",
    workspaceId,
    projectId: null,
    create: withProjectFolderClaim(
      workspaceId,
      projectKey,
      (all) =>
        Effect.gen(function* () {
          if (target && !all.some((workspace) => workspace.id === target.id && !workspace.deleted))
            return yield* denied();
          yield* scopeFolder(candidate, all, true);
          const current = yield* readFolder.pipe(
            Effect.mapError(() => refused("Could not read the project for this folder.")),
          );
          if (Option.isSome(current) && (current.value.id !== projectId || !recover))
            return yield* refused(
              "A project for this folder was just created. Try the move again.",
            );
          yield* writePendingMoves((moves) => ({
            ...moves,
            [thread.id]: { workspaceId, projectId },
          })).pipe(Effect.mapError(() => refused("Could not record the move.")));
        }),
      Effect.gen(function* () {
        const current = yield* readFolder.pipe(
          Effect.mapError(() => refused("Could not read the project for this folder.")),
        );
        if (Option.isSome(current) && current.value.id === projectId) return current.value;
        return yield* projects
          .create({
            commandId: CommandId.make(`thread-workspace-project:${yield* random.uuidV4()}`),
            projectId,
            title: path.basename(folder) || folder,
            workspaceRoot: folder,
          })
          .pipe(Effect.mapError(() => refused("Could not create the project for this folder.")));
      }),
      Effect.suspend(() => projects.getById(projectId)).pipe(
        Effect.map(Option.isNone),
        Effect.orElseSucceed(() => false),
      ),
    ).pipe(
      Effect.tapError(() =>
        Effect.suspend(() => projects.getById(projectId)).pipe(
          Effect.flatMap((project) =>
            Option.isNone(project) ? clearPendingMove(thread.id) : Effect.void,
          ),
          Effect.ignore,
        ),
      ),
    ),
  } as const;
});

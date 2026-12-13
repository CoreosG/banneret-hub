// Banneret Hub: where a moved thread lands on this machine. A No project thread cannot name this
// machine's No project by id, so it names a placeholder, and its repository arrives in a folder of
// its own there: No project is not itself a repository a checkout could be made from. A move may
// also ask for a new project, which this machine makes from the repository that arrives.
import {
  CommandId,
  HANDOFF_NO_PROJECT,
  handoffNewProjectName,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadImportInput,
  type Project,
  ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { newProjectFolderName } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
// oxlint-disable effecttsgo/node-builtin-import -- the id upstream derives is a plain SHA-256.
import * as NodeCrypto from "node:crypto";

import { unavailable } from "../mcp/threadAccess.ts";
import type { HandoffImport } from "../peer/handoff/HandoffImport.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import type { ProjectService } from "../project/ProjectService.ts";

/** The destination a thread names to land in the receiving machine's own No project. */
export const SCRATCH_DESTINATION = HANDOFF_NO_PROJECT;

const moveHash = (source: OrchestratorMcpThreadImportInput["source"]) =>
  NodeCrypto.createHash("sha256")
    .update(`${source.environmentId}\n${source.threadId}\n${source.handoffId}`)
    .digest("hex")
    .slice(0, 32);

/** The id upstream gives the thread an import of `source` creates, so its folder can be named before it lands. */
export const importedThreadId = (source: OrchestratorMcpThreadImportInput["source"]) =>
  `thread:import:${moveHash(source)}` as ThreadId;

/** The id of the project a move asks for: one per move, so a retry finds the one already made. */
export const newProjectIdOf = (source: OrchestratorMcpThreadImportInput["source"]) =>
  ProjectId.make(`handoff-project-${moveHash(source)}`);

/** Whether a move here may ask for a new project. */
export const makesNewProjects = Effect.serviceOption(ManagedProjectFolders).pipe(
  Effect.map(Option.isSome),
);

/** Where the project a move asks for will be, for the checks that run before it exists. */
export const plannedProjectFolder = Effect.fn("Banneret.plannedProjectFolder")(function* (
  namedProjectsRoot: string,
  name: string,
) {
  return (yield* Path.Path).join(namedProjectsRoot, newProjectFolderName(name));
});

// `invalid_request` tells the sender nothing landed, so it releases its thread.
const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Which of `projects` is this machine's No project; undefined when none is, or it cannot be told. */
export const noProjectAmong = Effect.fn("Banneret.noProjectAmong")(function* (
  projects: ReadonlyArray<Pick<Project, "id">>,
) {
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  if (Option.isNone(folders)) return undefined;
  for (const { id } of projects) {
    // A listing never fails over this mark.
    const scratch = yield* Effect.suspend(() => folders.value.isScratchProject(id)).pipe(
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (scratch) return id;
  }
  return undefined;
});

/**
 * Which of `projects` are a No project folder from before this one, such as T3 Code's. The server's
 * `legacyScratch` mark says so, never the name or the shape of the path.
 */
export const earlierNoProjectsAmong = Effect.fn("Banneret.earlierNoProjectsAmong")(function* (
  service: Pick<ProjectService["Service"], "listShells">,
  projects: ReadonlyArray<Pick<Project, "id">>,
) {
  // A listing never fails over this mark either.
  const shells = yield* Effect.suspend(() => service.listShells()).pipe(
    Effect.catchCause(() => Effect.succeed([])),
  );
  const earlier = new Set(shells.flatMap((shell) => (shell.legacyScratch ? [shell.id] : [])));
  return projects.flatMap(({ id }) => (earlier.has(id) ? [id] : []));
});

/** A destination: a project here, or one this move is about to make (`newName`). */
type Destination = Pick<Project, "id" | "workspaceRoot"> & { readonly newName?: string };

/** The project here that a move named. */
export const handoffDestination = Effect.fn("Banneret.handoffDestination")(function* (
  projects: Pick<ProjectService["Service"], "getById">,
  move: Pick<OrchestratorMcpThreadImportInput, "projectId" | "source" | "bundle">,
): Effect.fn.Return<
  Destination,
  OrchestratorMcpFailure,
  ManagedProjectFolders | FileSystem.FileSystem
> {
  const { projectId } = move;
  const newName = handoffNewProjectName(projectId);
  if (newName !== null) {
    const id = newProjectIdOf(move.source);
    const made = yield* projects.getById(id).pipe(Effect.mapError(unavailable));
    if (Option.isSome(made)) return made.value;
    if (move.bundle === undefined)
      return yield* refused("A new project needs the thread's repository, and none arrived.");
    const root = (yield* ManagedProjectFolders).namedProjectsRoot;
    yield* (yield* FileSystem.FileSystem)
      .makeDirectory(root, { recursive: true })
      .pipe(Effect.mapError(() => refused("The receiving machine cannot make new projects.")));
    return { id, workspaceRoot: root, newName };
  }
  const noProject = projectId === SCRATCH_DESTINATION;
  const localId = noProject
    ? (yield* (yield* ManagedProjectFolders).ensureScratchProject.pipe(
        Effect.mapError(() => refused("The receiving machine's No project cannot be used.")),
      )).projectId
    : projectId;
  const project = yield* projects.getById(localId).pipe(Effect.mapError(unavailable));
  if (Option.isSome(project)) return project.value;
  return yield* refused(
    noProject
      ? "The receiving machine's No project cannot be read."
      : `The receiving machine has no project with id ${projectId}. It may have been removed there: choose another project, or add this thread's repository there first.`,
  );
});

/**
 * The checkout a move's bundle becomes: a worktree of the project, for No project a folder of its
 * own, and for a new project that project's folder.
 */
export const handoffCheckout = Effect.fn("Banneret.handoffCheckout")(function* (
  handoffs: HandoffImport["Service"],
  projects: Pick<ProjectService["Service"], "create">,
  destination: Destination,
  move: Pick<OrchestratorMcpThreadImportInput, "projectId" | "source" | "title">,
  input: Omit<Parameters<HandoffImport["Service"]["applyBundle"]>[0], "projectId" | "repoRoot">,
) {
  const folders = yield* ManagedProjectFolders;
  const fileSystem = yield* FileSystem.FileSystem;
  const base = { ...input, projectId: destination.id };
  const { newName } = destination;
  if (newName !== undefined) {
    // Adding a project over a link needs full access, as t3_project_create does.
    if (input.fenced) return yield* refused("A new project there needs a link with full access.");
    // Made only when the import creates the thread, after every check has passed.
    return Effect.gen(function* () {
      const noProject = () => refused("The receiving machine could not make the new project.");
      const folder = yield* folders.claimNamedFolder(newName).pipe(Effect.mapError(noProject));
      const remove = fileSystem
        .remove(folder, { recursive: true, force: true })
        .pipe(Effect.ignore);
      const workspace = yield* handoffs
        .applyBundle({ ...base, repoRoot: folder, newRepository: true })
        .pipe(Effect.onError(() => remove));
      yield* projects
        .create({
          // Its own id each attempt: a command the server once refused stays refused.
          commandId: CommandId.make(`${destination.id}:${yield* Clock.currentTimeMillis}`),
          projectId: destination.id,
          title: newName,
          workspaceRoot: folder,
        })
        .pipe(
          Effect.mapError(noProject),
          Effect.onError(() => workspace.undo.pipe(Effect.andThen(remove))),
        );
      // The thread works in the project's own folder. If the thread cannot be made, the project
      // keeps the code, and a retry lands in it.
      return { ...workspace, worktreePath: null, undo: Effect.void };
    });
  }
  if (move.projectId !== SCRATCH_DESTINATION)
    return handoffs.applyBundle({ ...base, repoRoot: destination.workspaceRoot });
  // Made only when the import creates the thread, so a retried move leaves no extra folder.
  return Effect.gen(function* () {
    const noFolder = () => refused("The receiving machine could not make a folder for the thread.");
    const folder = Option.getOrUndefined(
      yield* folders
        .folderForThread({
          projectId: destination.id,
          threadId: importedThreadId(move.source),
          text: move.title,
        })
        .pipe(Effect.mapError(noFolder)),
    );
    if (folder === undefined) return yield* noFolder();
    const remove = fileSystem.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore);
    const workspace = yield* handoffs
      .applyBundle({ ...base, repoRoot: folder, newRepository: true })
      .pipe(Effect.onError(() => remove));
    return { ...workspace, undo: workspace.undo.pipe(Effect.andThen(remove)) };
  });
});

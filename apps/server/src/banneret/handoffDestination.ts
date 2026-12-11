// Banneret Hub: where a moved thread lands on this machine. A No project thread cannot name this
// machine's No project by id, so it names a placeholder, and its repository arrives in a folder of
// its own there: No project is not itself a repository a checkout could be made from.
import {
  HANDOFF_NO_PROJECT,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadImportInput,
  type Project,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
// @effect-diagnostics nodeBuiltinImport:off - the id upstream derives is a plain SHA-256.
import * as NodeCrypto from "node:crypto";

import { unavailable } from "../mcp/threadAccess.ts";
import type { HandoffImport } from "../peer/handoff/HandoffImport.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import type { ProjectService } from "../project/ProjectService.ts";

/** The destination a thread names to land in the receiving machine's own No project. */
export const SCRATCH_DESTINATION = HANDOFF_NO_PROJECT;

/** The id upstream gives the thread an import of `source` creates, so its folder can be named before it lands. */
export const importedThreadId = (source: OrchestratorMcpThreadImportInput["source"]) =>
  `thread:import:${NodeCrypto.createHash("sha256")
    .update(`${source.environmentId}\n${source.threadId}\n${source.handoffId}`)
    .digest("hex")
    .slice(0, 32)}` as ThreadId;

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

/** The project here that a move named. */
export const handoffDestination = Effect.fn("Banneret.handoffDestination")(function* (
  projects: Pick<ProjectService["Service"], "getById">,
  projectId: ProjectId,
) {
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

/** The checkout a move's bundle becomes: a worktree of the project, or for No project a folder of its own. */
export const handoffCheckout = Effect.fn("Banneret.handoffCheckout")(function* (
  handoffs: HandoffImport["Service"],
  destination: Project,
  move: Pick<OrchestratorMcpThreadImportInput, "projectId" | "source" | "title">,
  input: Omit<Parameters<HandoffImport["Service"]["applyBundle"]>[0], "projectId" | "repoRoot">,
) {
  const folders = yield* ManagedProjectFolders;
  const fileSystem = yield* FileSystem.FileSystem;
  const base = { ...input, projectId: destination.id };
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

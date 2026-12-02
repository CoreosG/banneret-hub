import { CommandId, isRetiredScratchRoot, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { expandHomePath } from "../os-jank.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import {
  ProjectInvalidError,
  ProjectService,
  layer as projectLayer,
} from "../project/ProjectService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";

export const projectServiceLayer = Layer.effect(
  ProjectService,
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    const path = yield* Path.Path;
    const allow = Effect.fn("BanneretScratch.allowProject")(function* (input: {
      projectId: ProjectId;
      workspaceRoot: string;
    }) {
      const expanded = yield* expandHomePath(input.workspaceRoot).pipe(
        Effect.provideService(Path.Path, path),
      );
      if (isRetiredScratchRoot(path.resolve(expanded)))
        return yield* new ProjectInvalidError({
          projectId: input.projectId,
          detail: "Use No project for this machine's scratch threads.",
        });
    });
    const create: ProjectService["Service"]["create"] = Effect.fn("BanneretScratch.createProject")(
      function* (input) {
        yield* allow(input);
        return yield* projects.create(input);
      },
    );
    const bootstrap: ProjectService["Service"]["bootstrap"] = Effect.fn(
      "BanneretScratch.bootstrapProject",
    )(function* (input) {
      yield* allow(input);
      return yield* projects.bootstrap(input);
    });
    const update: ProjectService["Service"]["update"] = Effect.fn("BanneretScratch.updateProject")(
      function* (input) {
        if (input.workspaceRoot !== undefined)
          yield* allow({ projectId: input.projectId, workspaceRoot: input.workspaceRoot });
        return yield* projects.update(input);
      },
    );
    return ProjectService.of({ ...projects, create, bootstrap, update });
  }),
).pipe(Layer.provide(projectLayer));

/** Move saved thread bindings into Hub's scratch root. Files in the old home stay untouched. */
export const repairRetiredScratch = Effect.fn("Banneret.repairRetiredScratch")(function* () {
  const store = yield* ProjectStoreV2;
  const retired = (yield* store.listShells()).filter((project) =>
    isRetiredScratchRoot(project.workspaceRoot),
  );
  if (retired.length === 0) return;

  const folders = yield* ManagedProjectFolders;
  const root = yield* folders.scratchRoot;
  if (Option.isNone(root) || isRetiredScratchRoot(root.value)) return;
  const { projectId } = yield* folders.ensureScratchProject;
  const projects = yield* ProjectService;
  const threads = yield* ThreadManagementService;
  const tasks = yield* ScheduledTaskService;
  const path = yield* Path.Path;
  for (const project of retired) {
    const snapshot = yield* threads.getShellSnapshot({ projectId: project.id });
    for (const thread of [...snapshot.threads, ...snapshot.archivedThreads]) {
      const current = thread.worktreePath;
      const alreadyAllocated = current !== null && path.dirname(current) === root.value;
      const folder = alreadyAllocated
        ? current
        : Option.getOrUndefined(
            yield* folders.folderForThread({
              projectId,
              threadId: thread.id,
              text: thread.title,
            }),
          );
      if (folder === undefined) continue;
      const command = (step: string) => CommandId.make(`scratch-repair:${step}:${thread.id}`);
      if (!alreadyAllocated)
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: command("folder"),
          threadId: thread.id,
          branch: null,
          worktreePath: folder,
        });
      // Repoint tasks before adopting so a restart can still find the thread on the old project.
      yield* tasks.moveThreadTasks({ threadIds: [thread.id], projectId });
      yield* threads.dispatch({
        type: "thread.project.adopt-folder",
        commandId: command("project"),
        threadId: thread.id,
        projectId,
        folder,
      });
    }
    yield* projects.delete({
      commandId: CommandId.make(`scratch-repair:retire:${project.id}`),
      projectId: project.id,
    });
  }
});

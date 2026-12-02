import { ProjectId, ThreadId } from "@t3tools/contracts";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { repairRetiredScratch } from "./scratchRepair.ts";

it.effect("repoints saved scratch threads and tasks before retiring the old project", () => {
  const retired = ProjectId.make("retired");
  const scratch = ProjectId.make("scratch");
  const thread = ThreadId.make("notes");
  const savedFolder = "/Users/test-user/.t3/scratch/notes";
  const root = "/Users/test-user/.banneret/scratch";
  const newFolder = root + "/notes";
  const operations: unknown[] = [];
  const layers = Layer.mergeAll(
    Path.layer,
    Layer.mock(ProjectStoreV2)({
      listShells: () =>
        Effect.succeed([{ id: retired, workspaceRoot: "/Users/test-user/.t3/scratch" }] as never),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/Users/test-user/.banneret/projects",
      scratchRoot: Effect.succeedSome(root),
      ensureScratchProject: Effect.succeed({ projectId: scratch }),
      folderForThread: (input) =>
        Effect.sync(() => {
          expect(input).toMatchObject({ projectId: scratch, threadId: thread });
          return Option.some(newFolder);
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getShellSnapshot: (input) =>
        Effect.sync(() => {
          expect(input).toEqual({ projectId: retired });
          return {
            threads: [],
            archivedThreads: [{ id: thread, title: "Notes", worktreePath: savedFolder }],
          } as never;
        }),
      dispatch: (command) =>
        Effect.sync(() => {
          operations.push(command);
          return { sequence: 1 } as never;
        }),
    }),
    Layer.mock(ScheduledTaskService)({
      moveThreadTasks: (input) => Effect.sync(() => void operations.push(input)),
    }),
    Layer.mock(ProjectService)({
      delete: (input) =>
        Effect.sync(() => {
          operations.push(input);
          return {} as never;
        }),
    }),
  );
  return Effect.gen(function* () {
    yield* repairRetiredScratch();
    expect(operations).toEqual([
      expect.objectContaining({
        type: "thread.metadata.update",
        threadId: thread,
        worktreePath: newFolder,
      }),
      { threadIds: [thread], projectId: scratch },
      expect.objectContaining({
        type: "thread.project.adopt-folder",
        threadId: thread,
        projectId: scratch,
        folder: newFolder,
      }),
      expect.objectContaining({ projectId: retired }),
    ]);
  }).pipe(Effect.provide(layers));
});

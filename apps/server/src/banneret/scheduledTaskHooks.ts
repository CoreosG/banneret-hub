import * as NodeUtil from "node:util";
import { ScheduledTaskError, type CommandId, type ScheduledTaskId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import {
  moveSchedulesAsCaller,
  enableScheduleAsCaller,
  saveScheduleAsCaller,
  VerifiedInputAuthor,
} from "./messageProvenance.ts";
import { makePauseStore as pauseStore } from "./PauseStore.ts";
import { installScheduleRevisions } from "./scheduleRevision.ts";

export const makePauseStore = installScheduleRevisions.pipe(Effect.andThen(pauseStore));

export { readScheduleAuthor, runSchedule, storeScheduleAuthor } from "./messageProvenance.ts";

export const provenanceScheduleService = (
  sql: SqlClient.SqlClient,
  notifyChanged: Effect.Effect<void>,
  idForCommand: (command: CommandId) => ScheduledTaskId,
  service: ScheduledTaskService["Service"],
): ScheduledTaskService["Service"] => ({
  ...service,
  upsert: saveScheduleAsCaller(sql, notifyChanged)(
    Effect.fnUntraced(function* (input: Parameters<typeof service.upsert>[0]) {
      return yield* service.upsert({ ...input, createdBy: yield* VerifiedInputAuthor });
    }),
    Effect.fnUntraced(function* (input: Parameters<typeof service.upsert>[0]) {
      // A move can be retried after a reload if deleting the source failed. An explicit
      // edit by id is still an edit, even if the client also sends the command id.
      if (input.id !== undefined || !input.commandId?.startsWith("move-task-")) return null;
      const task = yield* service.find(idForCommand(input.commandId));
      if (!task) return null;
      if (
        task.projectId !== input.projectId ||
        task.threadId !== input.threadId ||
        task.threadMode !== (input.threadMode ?? "continue") ||
        task.title !== input.title ||
        task.prompt !== input.prompt ||
        task.enabled !== input.enabled ||
        (task.gateScript ?? null) !== (input.gateScript ?? null) ||
        task.runtimeMode !== input.runtimeMode ||
        task.interactionMode !== input.interactionMode ||
        !NodeUtil.isDeepStrictEqual(task.modelSelection, input.modelSelection) ||
        !NodeUtil.isDeepStrictEqual(task.workspaceStrategy, input.workspaceStrategy) ||
        !NodeUtil.isDeepStrictEqual(task.schedule, input.schedule)
      )
        return yield* new ScheduledTaskError({
          taskId: task.id,
          message:
            "The destination schedule has changed. Review both copies before deleting the old one.",
        });
      return { task };
    }),
  ),
  setEnabled: enableScheduleAsCaller(sql, notifyChanged)(service.setEnabled),
  moveThreadTasks: moveSchedulesAsCaller(sql, notifyChanged)(service.moveThreadTasks),
});

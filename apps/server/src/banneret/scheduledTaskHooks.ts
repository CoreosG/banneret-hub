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
  service: ScheduledTaskService["Service"],
): ScheduledTaskService["Service"] => ({
  ...service,
  upsert: saveScheduleAsCaller(
    sql,
    notifyChanged,
  )(
    Effect.fnUntraced(function* (input: Parameters<typeof service.upsert>[0]) {
      return yield* service.upsert({ ...input, createdBy: yield* VerifiedInputAuthor });
    }),
  ),
  setEnabled: enableScheduleAsCaller(sql, notifyChanged)(service.setEnabled),
  moveThreadTasks: moveSchedulesAsCaller(sql, notifyChanged)(service.moveThreadTasks),
});

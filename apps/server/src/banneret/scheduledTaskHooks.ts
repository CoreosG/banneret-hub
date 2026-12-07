import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import {
  moveSchedulesAsCaller,
  enableScheduleAsCaller,
  saveScheduleAsCaller,
} from "./messageProvenance.ts";
import { makePauseStore as pauseStore } from "./PauseStore.ts";
import { installScheduleRevisions } from "./scheduleRevision.ts";

export const makePauseStore = installScheduleRevisions.pipe(Effect.andThen(pauseStore));

export {
  readScheduleAuthor,
  runSchedule,
  storeScheduleAuthor,
  VerifiedInputAuthor,
} from "./messageProvenance.ts";

export const provenanceScheduleService = (
  sql: SqlClient.SqlClient,
  notifyChanged: Effect.Effect<void>,
  service: ScheduledTaskService["Service"],
): ScheduledTaskService["Service"] => ({
  ...service,
  upsert: saveScheduleAsCaller(sql)(service.upsert),
  setEnabled: enableScheduleAsCaller(sql)(service.setEnabled),
  moveThreadTasks: moveSchedulesAsCaller(sql, notifyChanged)(service.moveThreadTasks),
});

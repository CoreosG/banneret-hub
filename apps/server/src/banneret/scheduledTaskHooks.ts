import * as Effect from "effect/Effect";
import { makePauseStore as pauseStore } from "./PauseStore.ts";
import { installScheduleRevisions } from "./scheduleRevision.ts";

export const makePauseStore = installScheduleRevisions.pipe(Effect.andThen(pauseStore));
export {
  enableScheduleAsCaller,
  readScheduleAuthor,
  runSchedule,
  storeScheduleAuthor,
  VerifiedInputAuthor,
} from "./messageProvenance.ts";

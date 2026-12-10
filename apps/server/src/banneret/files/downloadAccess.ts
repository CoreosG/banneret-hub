// Banneret Hub: upstream's own download link (an asset URL signed with `disposition: "attachment"`)
// follows the same transfer decision as the fork's file transfer, so a company's lock holds for any
// client. A company's lock covers only machines it provides; elsewhere upstream's route is unchanged.
import * as Effect from "effect/Effect";

import { configuredPoolHostId } from "../relay/Enrolment.ts";
import { checkTransfer } from "./transferAccess.ts";

/** Whether the file at this real path may be downloaded. A decision that cannot be made is a no. */
export const downloadAllowed = (realPath: string) =>
  configuredPoolHostId() === undefined
    ? Effect.succeed(true)
    : checkTransfer(realPath).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

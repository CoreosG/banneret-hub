// Banneret Hub: upstream's asset route hands a file's bytes to any client, as a download or as a
// preview, so a company's file transfer lock covers both. The lock reaches only a company's files,
// on a machine the company provides; every other file is served as upstream serves it.
import * as Effect from "effect/Effect";

import { configuredPoolHostId } from "../relay/Enrolment.ts";
import { transferAccess } from "./transferAccess.ts";

const companyAllows = Effect.fnUntraced(function* (realPath: string) {
  const { check, ownersFor } = yield* transferAccess(realPath);
  // The person's own switch hides the transfer actions; it never hides their own files. A contested
  // owner (null) may be a company, so the check decides, and refuses.
  if ([...ownersFor(realPath)].some((owner) => owner === null || owner?.kind === "enterprise"))
    yield* check(realPath);
  return true;
});

/** Whether the asset route may serve this real path. A decision that cannot be made is a no. */
export const assetFileAllowed = (realPath: string) =>
  configuredPoolHostId() === undefined
    ? Effect.succeed(true)
    : companyAllows(realPath).pipe(Effect.orElseSucceed(() => false));

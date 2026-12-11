// Banneret Hub: upstream's asset route hands a file's bytes to any client, as a download or as a
// preview, so a company's file transfer lock covers both. The lock reaches only a machine the
// company provides, and there a company's files and files no project owns. Every other file is
// served as upstream serves it.
import * as Effect from "effect/Effect";

import { isCompanyMachine } from "../relay/Enrolment.ts";
import { transferAccess } from "./transferAccess.ts";

const companyAllows = Effect.fnUntraced(function* (realPath: string) {
  const { check, ownersFor } = yield* transferAccess(realPath);
  const owners = [...ownersFor(realPath)];
  // The person's own switch hides the transfer actions; it never hides their own files. A contested
  // owner (null) may be a company, so the check decides, and refuses. So does it with no owner at all.
  if (owners.length === 0 || owners.some((owner) => owner === null || owner?.kind === "enterprise"))
    yield* check(realPath);
  return true;
});

/** Whether the asset route may serve this real path. A decision that cannot be made is a no. */
export const assetFileAllowed = (realPath: string) =>
  isCompanyMachine()
    ? companyAllows(realPath).pipe(Effect.orElseSucceed(() => false))
    : Effect.succeed(true);

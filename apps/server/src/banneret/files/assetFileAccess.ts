// Banneret Hub: upstream's asset route and file reader hand a file's contents to any client, so a
// company's file transfer lock covers them too. It reaches only a machine the company provides,
// where it covers every file; a person's own machine serves files as upstream does.
import * as Effect from "effect/Effect";
import { HttpServerResponse } from "effect/http";

import { isCompanyMachine } from "../relay/Enrolment.ts";
import { hostAllowsTransfer, transferAccess } from "./transferAccess.ts";

const companyAllows = Effect.fnUntraced(function* (realPath: string) {
  const { check, ownersFor } = yield* transferAccess(realPath);
  // The person's own switch hides the transfer actions; it never hides their own files. So only a
  // company's files, and contested ones (null) that may be a company's, run the full check.
  if ([...ownersFor(realPath)].some((owner) => owner === null || owner?.kind === "enterprise")) {
    yield* check(realPath);
    return true;
  }
  return yield* hostAllowsTransfer;
});

/** Whether this real path's contents may be sent to a client. A decision that cannot be made is a no. */
export const assetFileAllowed = (realPath: string) =>
  isCompanyMachine()
    ? companyAllows(realPath).pipe(Effect.orElseSucceed(() => false))
    : Effect.succeed(true);

/** The asset route's answer for a file the lock refuses, so a viewer can tell it from a missing one. */
export const lockedAssetResponse = () =>
  HttpServerResponse.jsonUnsafe(
    { reason: "company_locked" },
    { status: 403, headers: { "cache-control": "private, no-store" } },
  );

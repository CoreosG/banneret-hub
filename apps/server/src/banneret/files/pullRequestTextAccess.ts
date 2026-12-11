// Banneret Hub: a change request's diff is the repository's file text, read from its host, so the
// company's file transfer lock covers it as it covers the checkout. This guards the app's reads;
// MCP's are guarded in mcpTextAccess.ts.
import { PullRequestOperationError, type PullRequestRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import { isCompanyMachine } from "../relay/Enrolment.ts";
import { repositoryTextAllowed } from "./assetFileAccess.ts";

/** Runs `read` for a client unless the company's lock covers the change request's checkout. */
export const unlockedPullRequestText = Effect.fnUntraced(function* <A, E, R>(
  pullRequests: PullRequestService.PullRequestService["Service"],
  operation: "diff" | "diffFileContents",
  ref: PullRequestRef,
  read: Effect.Effect<A, E, R>,
) {
  // Asked before the read, so a patch cached while unlocked is not sent after the lock.
  if (isCompanyMachine()) {
    const checkout = yield* pullRequests.checkoutRoot(ref);
    if (!(yield* repositoryTextAllowed(checkout))) {
      return yield* new PullRequestOperationError({
        operation,
        detail: "Your company has locked file transfer, so this diff cannot be shown.",
        reason: "company_locked",
      });
    }
  }
  return yield* read;
});

// Banneret Hub: every save that renames a temp file over the old one goes through this on Windows.
import { isWindowsRenameLock } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";

/** Effect's file system fails with a `PlatformError`; a Node call is passed as the `cause`. */
const isLocked = (error: unknown): boolean => {
  if (error instanceof PlatformError.PlatformError) return isWindowsRenameLock(error);
  const { code, cause } = error as { readonly code?: unknown; readonly cause?: unknown };
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") return true;
  return cause instanceof Error && isLocked(cause);
};

/**
 * Windows refuses to replace a file while anything, here or a virus scanner, has it open.
 * Retries `rename` there for about 2 s, then fails with its error. Elsewhere it runs once.
 */
export const retryLockedRename = Effect.fnUntraced(function* <A, E, R>(
  rename: Effect.Effect<A, E, R>,
) {
  const platform = yield* HostProcess.Platform;
  return yield* Effect.retry(rename, {
    times: 20,
    schedule: Schedule.spaced("100 millis"),
    while: (error: E) => platform === "win32" && isLocked(error),
  });
});

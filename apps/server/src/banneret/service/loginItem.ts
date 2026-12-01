// Banneret Hub: macOS lists a background item under the name of the file its launch agent
// starts, and the runtime is named `t3`. So the agent starts this script, which has the
// product's name and becomes the runtime in the same process: launchd supervises it as before.
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { loginItemPath } from "./loginItemPlist.ts";

export { loginItemPlistLines } from "./loginItemPlist.ts";

const LOGIN_ITEM_SCRIPT =
  '#!/bin/sh\n# macOS names the background item after this file.\nexec "$@"\n';

/** Only launchd starts the item; elsewhere there is nothing to be missing. */
export const loginItemCurrent = (fs: FileSystem.FileSystem, kind: string, baseDir: string) =>
  kind === "launchd" ? fs.exists(loginItemPath(baseDir)) : Effect.succeed(true);

/** Written before the launch agent that starts it, in one rename. */
export const writeLoginItem = Effect.fn("banneret.loginItem.write")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  baseDir: string,
) {
  const target = loginItemPath(baseDir);
  const directory = path.dirname(target);
  yield* fs.makeDirectory(directory, { recursive: true });
  const staging = yield* fs.makeTempFileScoped({ directory, prefix: ".login-item-" });
  yield* fs.writeFileString(staging, LOGIN_ITEM_SCRIPT);
  yield* fs.chmod(staging, 0o755);
  yield* fs.rename(staging, target);
}, Effect.scoped);

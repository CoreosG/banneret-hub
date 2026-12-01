// Banneret Hub: macOS lists a background item under the name of the file its launch agent
// starts, and the runtime is named `t3`. So the agent starts this script, which has the
// product's name and becomes the runtime in the same process: launchd supervises it as before.
// The app's bundle id lets macOS show the desktop app for the item where it accepts that.
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

const BUNDLE_ID = "com.coreosg.banneret-hub";

const LOGIN_ITEM_SCRIPT =
  '#!/bin/sh\n# macOS names the background item after this file.\nexec "$@"\n';

/** Outside the version folders, so an update never moves it. */
export const loginItemPath = (baseDir: string) => `${baseDir}/runtime/Banneret Hub`;

/** The plist's lines that name the item, up to and including the script that starts it. */
export const loginItemPlistLines = (baseDir: string, escapeXml: (text: string) => string) => [
  `  <key>AssociatedBundleIdentifiers</key>`,
  `  <string>${BUNDLE_ID}</string>`,
  `  <key>ProgramArguments</key>`,
  `  <array>`,
  `    <string>${escapeXml(loginItemPath(baseDir))}</string>`,
];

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

// Banneret Hub: a command that no installer put on PATH, such as one updated in place, asks
// once at its first run at a terminal whether to add its folder. See `pathOffer.ts`.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  isVersionExecutable,
  readPosixLauncherTarget,
  windowsShimTarget,
} from "../../cloud/pinnedRuntime.ts";
import { SERVICE_UNIT_ENV } from "../../cloud/serviceProtocol.ts";
import {
  ASKED_FILE,
  askedMarkerFailed,
  offerPathSetup,
  type PathOfferPrompt,
  writeAskedMarker,
} from "./pathOffer.ts";

/** `<home>/runtime` when this is an installed runtime, `<home>/runtime/versions/<v>/t3`. */
const installedRuntimeDir = Effect.gen(function* () {
  if (!(yield* HostProcess.IsExecutable)) return undefined;
  const path = yield* Path.Path;
  const versionsDir = path.dirname(path.dirname(yield* HostProcess.ExecutablePath));
  const runtimeDir = path.dirname(versionsDir);
  return path.basename(versionsDir) === "versions" && path.basename(runtimeDir) === "runtime"
    ? runtimeDir
    : undefined;
});

/** The folder whose `banneret` runs a version in this runtime folder: the one to put on PATH. */
const ownCommandDir = Effect.fn("banneret.pathOffer.ownCommandDir")(function* (runtimeDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const windows = (yield* HostProcess.Platform) === "win32";
  const realPath = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => file));
  const versionsDir = path.join(runtimeDir, "versions");
  const realVersionsDir = yield* realPath(versionsDir);
  const recorded = yield* fs
    .readFileString(path.join(runtimeDir, "launchers"))
    .pipe(Effect.orElseSucceed(() => ""));
  const directories = [
    environment.T3CODE_INSTALL_BIN_DIR?.trim() ||
      path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),
    ...recorded
      .split(/\r?\n/)
      .filter((launcher) => path.isAbsolute(launcher))
      .map((launcher) => path.dirname(launcher)),
  ];
  for (const directory of directories) {
    if (!path.isAbsolute(directory)) continue;
    const command = path.join(directory, windows ? "banneret.cmd" : "banneret");
    const target = windows
      ? yield* fs.readFileString(command).pipe(
          Effect.map(windowsShimTarget),
          Effect.orElseSucceed(() => undefined),
        )
      : // The installers' script, or a link into the versions folder.
        ((yield* readPosixLauncherTarget(command)) ??
        (yield* fs.realPath(command).pipe(Effect.orElseSucceed(() => undefined))));
    if (
      target !== undefined &&
      (isVersionExecutable(path, versionsDir, target) ||
        isVersionExecutable(path, realVersionsDir, yield* realPath(target)))
    ) {
      return directory;
    }
  }
  return undefined;
});

/**
 * Before a command of an installed runtime, once for its home: when no `banneret` is on PATH,
 * asks to add the folder that has it. The caller has already ruled out scripts and
 * machine-readable output. Returns false when the person quits the question, so the command
 * they typed does not run.
 */
export const offerPathOnFirstRun = Effect.fn("banneret.pathOffer.firstRun")(function* <
  E,
  R,
  TerminalR,
>(prompt: PathOfferPrompt<E, R, TerminalR>) {
  const runtimeDir = yield* installedRuntimeDir;
  if (runtimeDir === undefined) return true;
  const environment = yield* HostProcess.Environment;
  // In the service or an agent's thread no person asked, and there is only one question.
  if (environment[SERVICE_UNIT_ENV] || environment.T3CODE_THREAD_ID) return true;
  if (yield* askedMarkerFailed) return true;
  if ((yield* resolveCommandPath("banneret", { env: environment })) !== null) return true;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const asked = path.join(runtimeDir, ASKED_FILE);
  if (yield* fs.exists(asked).pipe(Effect.orElseSucceed(() => false))) return true;
  const binDir = yield* ownCommandDir(runtimeDir);
  if (binDir === undefined || !(yield* prompt.interactive)) return true;
  let quit = false;
  const offered = yield* offerPathSetup(
    { onPath: false, shadowedBy: undefined, binDir },
    {
      interactive: Effect.succeed(true),
      confirm: (message) =>
        prompt.confirm(message).pipe(
          Effect.tap((answer) =>
            Effect.sync(() => {
              quit = answer === undefined;
            }),
          ),
        ),
    },
  );
  // A shell with no known startup file gets the one line, also once.
  if (!offered) {
    yield* Console.log(`Add ${binDir} to your PATH to run \`t3\` from any folder.`);
  }
  // Also when nothing was asked, so what was printed is not printed before every command.
  yield* writeAskedMarker(asked);
  yield* Console.log("");
  return !quit;
});

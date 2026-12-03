// Banneret Hub: a printed command names an installed runtime by what a person types, never by
// its `runtime/versions/<version>/` folder. The installers write the PATH command as a script,
// which upstream's own check does not follow, so it printed that folder even with the command on
// PATH.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { readPosixLauncherTarget } from "../../cloud/pinnedRuntime.ts";
import { SERVICE_UNIT_ENV } from "../../cloud/serviceProtocol.ts";
import { resolveBaseDir } from "../../os-jank.ts";
import { launcherName, POSIX_LAUNCHER } from "./launcherNames.ts";

const INSTALLED_RUNTIME = /[\\/]runtime[\\/]versions[\\/][^\\/]+[\\/]t3(?:\.exe)?$/;

/**
 * For the CLI running from `entry`: none unless it is an installed runtime with a `banneret`
 * command, on PATH or in the folder the installers link into. `offPath` is that command's path
 * when PATH does not have it. Inside the background service PATH is the service's, not the
 * terminal the hint is for, so the command's own path is named whenever it exists.
 */
const installedCommand = Effect.fn("banneret.publicCommand.installed")(function* (entry: string) {
  if (!(yield* HostProcess.IsExecutable) || !INSTALLED_RUNTIME.test(entry)) {
    return Option.none<{ readonly offPath: Option.Option<string> }>();
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const insideService = (environment[SERVICE_UNIT_ENV] ?? "") !== "";
  const onPath = insideService
    ? null
    : yield* resolveCommandPath(POSIX_LAUNCHER, { env: environment });
  if (onPath !== null) {
    // The command that runs first has to be this install's, not another one's.
    const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => file));
    const script = yield* real(onPath);
    const target = (yield* readPosixLauncherTarget(script)) ?? script;
    return (yield* real(target)) === (yield* real(entry)) ||
      (yield* HostProcess.Platform) === "win32"
      ? Option.some({ offPath: Option.none<string>() })
      : Option.none();
  }
  const link = path.join(
    environment.T3CODE_INSTALL_BIN_DIR?.trim() ||
      path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),
    launcherName((yield* HostProcess.Platform) === "win32"),
  );
  return (yield* fs.exists(link).pipe(Effect.orElseSucceed(() => false)))
    ? Option.some({ offPath: Option.some(link) })
    : Option.none();
});

/**
 * The command a hint names when this is an installed runtime, shaped by `withArgs`: the installed
 * `banneret` on PATH is what `command` already says, one PATH lacks is named by its path (a
 * launcher, which a root hint needs no PATH for). None for any other runtime.
 */
export const hostCommand = Effect.fn("banneret.publicCommand.hostCommand")(function* (
  entry: string,
  command: string,
  withArgs: (prefix: string) => string,
  quote: (platform: NodeJS.Platform, word: string) => string,
) {
  const installed = yield* installedCommand(entry);
  if (Option.isNone(installed)) return Option.none<{ command: string; launcher: boolean }>();
  const link = installed.value.offPath;
  if (Option.isNone(link)) return Option.some({ command: withArgs(command), launcher: false });
  const platform = yield* HostProcess.Platform;
  const subcommand = command.slice(command.indexOf(" ") + 1);
  return Option.some({
    command: withArgs(
      `${platform === "win32" ? "& " : ""}${quote(platform, link.value)} ${subcommand}`,
    ),
    launcher: true,
  });
});

/**
 * The `--base-dir` a hint has to repeat. None for the home a command without the flag uses,
 * both here and in a terminal that does not set the home variable.
 */
const hintBaseDir = Effect.fn("banneret.publicCommand.hintBaseDir")(function* (
  flag: Option.Option<string>,
) {
  if (Option.isNone(flag)) return flag;
  const standard = yield* resolveBaseDir(undefined);
  const inherited = yield* resolveBaseDir((yield* HostProcess.Environment).T3CODE_HOME);
  const given = yield* resolveBaseDir(flag.value);
  return given === standard && inherited === standard ? Option.none<string>() : flag;
});

/** The arguments of a hint: the home it has to name, then the caller's. */
const hintArguments = Effect.fn("banneret.publicCommand.hintArguments")(function* (
  baseDir: Option.Option<string>,
  args: ReadonlyArray<string>,
) {
  const hinted = yield* hintBaseDir(baseDir);
  return [
    ...Option.match(hinted, { onNone: () => [], onSome: (dir) => ["--base-dir", dir] }),
    ...args,
  ];
});

export const hostHint = <E, R>(
  baseDir: Option.Option<string>,
  args: ReadonlyArray<string>,
  resolveCommand: (args: ReadonlyArray<string>) => Effect.Effect<{ command: string }, E, R>,
) =>
  hintArguments(baseDir, args).pipe(
    Effect.flatMap(resolveCommand),
    Effect.map(({ command }) => command),
  );

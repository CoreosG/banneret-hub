// Banneret Hub: asks once to add the `banneret` folder to PATH: at an interactive install, or at
// the first terminal run of a command updated in place. Safety: no startup file or PATH value
// changes without a yes, existing entries keep their order, and the folder goes last. Without a
// terminal an install only prints the command.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { pathSetup, pathSetupCommand } from "@t3tools/shared/shell";
import { windowsPowerShellEnvironment } from "@t3tools/shared/windowsSystem";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { Prompt } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** Agents can run commands in a terminal that nobody answers; no answer counts as no. */
const PROMPT_TIMEOUT = Duration.seconds(30);
const ADDED_COMMENT = "# Added by Banneret Hub";
/** In a home's `runtime` folder once the question was asked there, by this or an installer. */
export const ASKED_FILE = "path-offer-asked";

/**
 * Reads or appends to the user's own PATH value. It is written back with its registry kind, so
 * `%VAR%` entries stay unexpanded, and open windows are told about the change. A failed read
 * exits nonzero, so it can never replace PATH wholesale.
 */
const WINDOWS_USER_PATH_SCRIPT = `
$ErrorActionPreference = 'Stop'
$dir = $env:BANNERET_PATH_DIR
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$saved = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$entries = $saved -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\', '/') }
if ($entries -contains $dir.TrimEnd('\\', '/')) { [Console]::Out.Write('present'); exit 0 }
if ($env:BANNERET_PATH_ADD -ne '1') { [Console]::Out.Write('absent'); exit 0 }
$kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
if ($key.GetValueNames() -contains 'Path' -and $key.GetValueKind('Path') -eq 'String') {
  $kind = [Microsoft.Win32.RegistryValueKind]::String
}
$value = if ($saved -eq '') { $dir } elseif ($saved.EndsWith(';')) { "$saved$dir" } else { "$saved;$dir" }
$key.SetValue('Path', $value, $kind)
Add-Type -Namespace Banneret -Name Env -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);'
$result = [System.UIntPtr]::Zero
[void][Banneret.Env]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
[Console]::Out.Write('added')
`;

/**
 * The same append as a line to paste into PowerShell, for someone who is not asked. It keeps the
 * value's registry kind and adds nothing when the folder is there, so pasting it twice is safe.
 */
export const windowsPathCommand = (directory: string) =>
  `$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $d = '${directory.replaceAll("'", "''")}'; $p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); if (@($p -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\', '/') }) -notcontains $d.TrimEnd('\\', '/')) { $t = if ($k.GetValueNames() -contains 'Path') { $k.GetValueKind('Path') } else { 'ExpandString' }; $k.SetValue('Path', ("$p".TrimEnd(';') + ";$d").TrimStart(';'), $t) }`;

/** A reference so a test can give each case its own; a process shares the default. */
export const MarkerState = Context.Reference<{ failed: boolean }>(
  "banneret/pathOffer/MarkerState",
  {
    defaultValue: () => ({ failed: false }),
  },
);

/**
 * Writes the marker that the question was asked. A marker that cannot be written would mean the
 * question comes back before every command, so the first failed write is logged and the process
 * asks nothing more. False then, and for a write that failed before.
 */
export const writeAskedMarker = Effect.fn("banneret.pathOffer.writeMarker")(function* (
  file: string,
) {
  const state = yield* MarkerState;
  if (state.failed) return false;
  const fs = yield* FileSystem.FileSystem;
  const written = yield* fs.writeFileString(file, "").pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!written) {
    state.failed = true;
    yield* Effect.logWarning(`Could not write ${file}, so the PATH question is not asked.`);
  }
  return written;
});

export const askedMarkerFailed = Effect.map(MarkerState, (state) => state.failed);

/** Remembers, for an installed runtime, that its home's person has had the question. */
const recordAsked = Effect.gen(function* () {
  if (!(yield* HostProcess.IsExecutable)) return true;
  const path = yield* Path.Path;
  const versionsDir = path.dirname(path.dirname(yield* HostProcess.ExecutablePath));
  const runtimeDir = path.dirname(versionsDir);
  if (path.basename(versionsDir) !== "versions" || path.basename(runtimeDir) !== "runtime") {
    return true;
  }
  return yield* writeAskedMarker(path.join(runtimeDir, ASKED_FILE));
});

/** The startup file and line for this shell, including bash on macOS. */
export const shellPathSetup = (input: Parameters<typeof pathSetup>[0]) => {
  const macBash = input.platform === "darwin" && input.shell?.split("/").pop() === "bash";
  if (!macBash) {
    const setup = pathSetup(input);
    return setup === undefined
      ? undefined
      : { ...setup, macBash, command: pathSetupCommand(input)! };
  }
  const setup = pathSetup({ ...input, platform: "linux" });
  if (setup === undefined) return undefined;
  const file = "~/.bash_profile";
  return {
    file,
    line: setup.line,
    macBash,
    command: pathSetupCommand({ ...input, platform: "linux" })!.replace(setup.file, file),
  };
};

const runUserPathScript = (directory: string, add: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const environment = yield* HostProcess.Environment;
      const root = environment.SystemRoot ?? environment.windir;
      const powershell = root
        ? `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
        : "powershell.exe";
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          powershell,
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_USER_PATH_SCRIPT],
          {
            stdin: "ignore",
            stderr: "ignore",
            env: windowsPowerShellEnvironment(powershell, {
              ...environment,
              // Always set, so an inherited value can never turn a read into a write.
              BANNERET_PATH_DIR: directory,
              BANNERET_PATH_ADD: add ? "1" : "0",
            }),
            extendEnv: false,
          },
        ),
      );
      const [stdout, exitCode] = yield* Effect.all(
        [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
        { concurrency: "unbounded" },
      );
      return exitCode === 0 ? Option.some(stdout.trim()) : Option.none<string>();
    }),
  ).pipe(Effect.orElseSucceed(() => Option.none<string>()));

export interface PathOfferPrompt<E, R, TerminalR> {
  /** Whether someone is at a terminal to answer. */
  readonly interactive: Effect.Effect<boolean, never, TerminalR>;
  /** Undefined when the user quits the prompt. */
  readonly confirm: (message: string) => Effect.Effect<boolean | void, E, R>;
}

/**
 * A prompt only for a person at the terminal: a background job that reads the terminal is
 * stopped by the shell, so `foreground` has to say yes too.
 */
export const terminalPrompt = <E, R>(foreground: Effect.Effect<boolean, E, R>) => ({
  interactive: Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
    if (environment.CI || environment.TERM === "dumb") return false;
    return yield* foreground.pipe(Effect.orElseSucceed(() => false));
  }),
  confirm: (message: string) =>
    Prompt.run(Prompt.Confirm({ message, initial: false })).pipe(
      Effect.catchTags({ QuitError: () => Effect.void }),
    ),
});

const ask = <E, R, TerminalR>(prompt: PathOfferPrompt<E, R, TerminalR>, message: string) =>
  recordAsked.pipe(
    Effect.flatMap((recorded) => (recorded ? prompt.confirm(message) : Effect.succeed(false))),
    Effect.timeoutOption(PROMPT_TIMEOUT),
    Effect.map((answer) => Option.isSome(answer) && answer.value === true),
    Effect.orElseSucceed(() => false),
  );

/** bash at login reads only `~/.profile` here, and that never loads `~/.bashrc`. */
const loginSkipsBashrc = Effect.fn("banneret.pathOffer.loginSkipsBashrc")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of [".bash_profile", ".bash_login"]) {
    if (yield* fs.exists(path.join(home, name)).pipe(Effect.orElseSucceed(() => false))) {
      return false;
    }
  }
  const profile = yield* fs.readFileString(path.join(home, ".profile")).pipe(Effect.option);
  return Option.isSome(profile) && !profile.value.includes(".bashrc");
});

/**
 * Offers to put `installed.binDir` on PATH. Returns false when there is nothing to offer, so
 * the caller prints its own outcome.
 */
export const offerPathSetup = Effect.fn("banneret.pathOffer.offer")(function* <E, R, TerminalR>(
  installed: {
    readonly onPath: boolean;
    readonly shadowedBy: string | undefined;
    readonly binDir: string;
  },
  prompt: PathOfferPrompt<E, R, TerminalR>,
) {
  // With another command earlier on PATH, adding this folder last would change nothing.
  if (installed.onPath || installed.shadowedBy !== undefined) return false;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { binDir } = installed;
  const openNew = "Then open a new terminal and run `t3`.";

  if (platform === "win32") {
    // PATH would split the folder at the `;`.
    if (binDir.includes(";")) return false;
    const where = "your user PATH (HKCU\\Environment\\Path)";
    const saved = yield* runUserPathScript(binDir, false);
    if (Option.getOrUndefined(saved) === "present") {
      yield* Console.log(`${binDir} is already on ${where}. Open a new window and run \`t3\`.`);
      return true;
    }
    if (Option.isSome(saved) && (yield* prompt.interactive)) {
      if (yield* ask(prompt, `Add ${binDir} to the end of ${where}?`)) {
        const added = yield* runUserPathScript(binDir, true);
        if (Option.getOrUndefined(added) === "added") {
          yield* Console.log(`Added ${binDir} to ${where}. Open a new window and run \`t3\`.`);
          return true;
        }
        yield* Console.error("Could not update your PATH, so it was left unchanged.");
      }
    }
    yield* Console.log(`${binDir} is not on your PATH yet. In PowerShell, add it with:`);
    yield* Console.log(`  ${windowsPathCommand(binDir)}`);
    yield* Console.log("Then open a new window and run `t3`.");
    return true;
  }

  const shellSetup = shellPathSetup({
    directory: binDir,
    home,
    shell: environment.SHELL,
    platform,
    configHome: environment.XDG_CONFIG_HOME,
    zdotdir: environment.ZDOTDIR,
  });
  if (shellSetup === undefined) return false;
  const exists = (name: string) =>
    fs.exists(path.join(home, name)).pipe(Effect.orElseSucceed(() => false));
  const setup =
    shellSetup.file === "~/.bashrc" && (yield* loginSkipsBashrc(home))
      ? {
          ...shellSetup,
          file: "~/.profile",
          command: shellSetup.command.replace(shellSetup.file, "~/.profile"),
        }
      : shellSetup;
  const inHome = (file: string) =>
    file.startsWith("~/") ? path.join(home, file.slice("~/".length)) : file;
  const file = inHome(setup.file);
  const contents = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
  if (contents.split(/\r?\n/).includes(setup.line)) {
    yield* Console.log(`${setup.file} already adds ${binDir} to PATH. ${openNew}`);
    return true;
  }
  if (yield* prompt.interactive) {
    // bash reads only the first of these at login, so a new ~/.bash_profile would hide the
    // one in use today. The new file loads it first.
    let hidden: string | undefined;
    if (setup.macBash && !(yield* exists(".bash_profile"))) {
      hidden = (yield* exists(".bash_login"))
        ? ".bash_login"
        : (yield* exists(".profile"))
          ? ".profile"
          : undefined;
    }
    const change =
      hidden === undefined
        ? `This appends one line to ${setup.file}.`
        : `This creates ${setup.file}, which loads your ~/${hidden} and then adds the folder.`;
    if (yield* ask(prompt, `${binDir} is not on your PATH. Add it? ${change}`)) {
      const loadHidden = hidden === undefined ? "" : `[ -r ~/${hidden} ] && . ~/${hidden}\n`;
      const written = yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
        // Appended, so what is already in the file and on PATH keeps its order.
        Effect.andThen(
          fs.writeFileString(file, `\n${ADDED_COMMENT}\n${loadHidden}${setup.line}\n`, {
            flag: "a",
          }),
        ),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (written) {
        yield* Console.log(`Added ${binDir} to PATH in ${setup.file}. ${openNew}`);
        return true;
      }
      yield* Console.error(`Could not write ${setup.file}.`);
    }
  }
  yield* Console.log(`${binDir} is not on your PATH yet. Add it with:`);
  yield* Console.log(`  ${setup.command}`);
  yield* Console.log(openNew);
  return true;
});

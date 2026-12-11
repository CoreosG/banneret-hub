import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { posixLauncherScript } from "../../cloud/pinnedRuntime.ts";
import { offerPathOnFirstRun } from "./firstRun.ts";
import { MarkerState, offerPathSetup, shellPathSetup, windowsPathCommand } from "./pathOffer.ts";

// Skipped on Windows: these edit POSIX shell profiles, and Windows keeps PATH in the registry.
const windows = HostProcess.Platform.defaultValue() === "win32";

const setup = Effect.fn("test.path_offer_setup")(function* (
  options: {
    readonly platform?: NodeJS.Platform;
    readonly shell?: string;
    readonly interactive?: boolean;
    readonly answer?: boolean | void;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "bn-path-offer-" });
  const binDir = path.join(home, ".local", "bin");
  const questions: Array<string> = [];
  const prompt = {
    interactive: Effect.succeed(options.interactive ?? true),
    confirm: (message: string) =>
      Effect.sync(() => {
        questions.push(message);
        return "answer" in options ? options.answer : true;
      }),
  };
  const offer = (installed: { onPath?: boolean; shadowedBy?: string } = {}) =>
    offerPathSetup(
      { onPath: installed.onPath ?? false, shadowedBy: installed.shadowedBy, binDir },
      prompt,
    ).pipe(
      Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {
        SHELL: options.shell ?? "/bin/zsh",
        ...options.env,
      }),
    );
  const read = (name: string) =>
    fs.readFileString(path.join(home, name)).pipe(Effect.orElseSucceed(() => undefined));
  const write = (name: string, contents: string) =>
    fs.writeFileString(path.join(home, name), contents);
  const files = fs.readDirectory(home, { recursive: true });
  return { home, binDir, questions, offer, read, write, files };
});

const output = Effect.map(TestConsole.logLines, (lines) => lines.join("\n"));

it.layer(Layer.mergeAll(NodeServices.layer, TestConsole.layer))("install PATH offer", (it) => {
  it.effect.each(
    (
      [
        ["linux", "/bin/zsh", ".zshrc", 'export PATH="$PATH:$HOME/.local/bin"'],
        ["darwin", "/bin/zsh", ".zshrc", 'export PATH="$PATH:$HOME/.local/bin"'],
        ["linux", "/bin/bash", ".bashrc", 'export PATH="$PATH:$HOME/.local/bin"'],
        ["darwin", "/bin/bash", ".bash_profile", 'export PATH="$PATH:$HOME/.local/bin"'],
        [
          "linux",
          "/usr/bin/fish",
          ".config/fish/config.fish",
          "fish_add_path --append --path $HOME/.local/bin",
        ],
      ] as const
    ).filter(() => !windows),
  )("on yes, appends the line for %s %s to %s", ([platform, shell, file, line]) =>
    Effect.gen(function* () {
      const harness = yield* setup({ platform, shell });
      assert.isTrue(yield* harness.offer());
      assert.equal(yield* harness.read(file), `\n# Added by Banneret Hub\n${line}\n`);
      assert.equal(harness.questions.length, 1);
      assert.include(harness.questions[0], `~/${file}`);
      // A second install finds the line and neither asks nor writes again.
      assert.isTrue(yield* harness.offer());
      assert.equal(harness.questions.length, 1);
      assert.equal(yield* harness.read(file), `\n# Added by Banneret Hub\n${line}\n`);
    }),
  );

  it.effect.skipIf(windows)("keeps what the file already has, and adds the folder last", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      const before = 'export PATH="/opt/mine:$PATH"\n# last comment';
      yield* harness.write(".zshrc", before);
      yield* harness.offer();
      assert.equal(
        yield* harness.read(".zshrc"),
        `${before}\n# Added by Banneret Hub\nexport PATH="$PATH:$HOME/.local/bin"\n`,
      );
    }),
  );

  it.effect.each(
    (
      [
        ["no", false],
        ["quitting the prompt", undefined],
      ] as const
    ).filter(() => !windows),
  )("on %s, changes no file and prints the line", ([, answer]) =>
    Effect.gen(function* () {
      const harness = yield* setup({ answer });
      yield* harness.write(".zshrc", "mine\n");
      assert.isTrue(yield* harness.offer());
      assert.equal(yield* harness.read(".zshrc"), "mine\n");
      assert.include(yield* output, `>> ~/.zshrc`);
    }),
  );

  it.effect.skipIf(windows)(
    "without a terminal, asks nothing, changes no file and prints the line",
    () =>
      Effect.gen(function* () {
        for (const [platform, shell] of [
          ["linux", "/bin/zsh"],
          ["darwin", "/bin/bash"],
        ] as const) {
          const harness = yield* setup({ platform, shell, interactive: false });
          assert.isTrue(yield* harness.offer());
          assert.deepEqual(harness.questions, []);
          assert.deepEqual(yield* harness.files, []);
        }
        const printed = yield* output;
        assert.include(printed, `>> ~/.zshrc`);
        assert.include(printed, `>> ~/.bash_profile`);
      }),
  );

  it.effect.each(([[".profile"], [".bash_login"]] as const).filter(() => !windows))(
    "a new ~/.bash_profile loads the %s it would otherwise hide",
    ([hidden]) =>
      Effect.gen(function* () {
        const harness = yield* setup({ platform: "darwin", shell: "/bin/bash" });
        yield* harness.write(hidden, "export MINE=1\n");
        yield* harness.offer();
        assert.include(harness.questions[0], `loads your ~/${hidden}`);
        assert.equal(
          yield* harness.read(".bash_profile"),
          `\n# Added by Banneret Hub\n[ -r ~/${hidden} ] && . ~/${hidden}\nexport PATH="$PATH:$HOME/.local/bin"\n`,
        );
        assert.equal(yield* harness.read(hidden), "export MINE=1\n");
      }),
  );

  it.effect("appends to an existing ~/.bash_profile without loading anything", () =>
    Effect.gen(function* () {
      const harness = yield* setup({ platform: "darwin", shell: "/bin/bash" });
      yield* harness.write(".profile", "p\n");
      yield* harness.write(".bash_profile", "b\n");
      yield* harness.offer();
      assert.notInclude(yield* harness.read(".bash_profile"), ".profile");
    }),
  );

  it.effect("offers nothing when the folder is on PATH, shadowed, or the shell is unknown", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      assert.isFalse(yield* harness.offer({ onPath: true }));
      assert.isFalse(yield* harness.offer({ shadowedBy: "/usr/bin/banneret" }));
      const unknown = yield* setup({ shell: "/bin/tcsh" });
      assert.isFalse(yield* unknown.offer());
      assert.deepEqual([...harness.questions, ...unknown.questions], []);
    }),
  );

  it.effect("reads the Windows PATH without PowerShell 7's module path", () =>
    Effect.gen(function* () {
      const spawned: Array<ChildProcess.CommandOptions> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          if (command._tag !== "StandardCommand") throw new Error("Expected a standard command");
          spawned.push(command.options);
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make("present")),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const test = yield* setup({
        platform: "win32",
        env: {
          SystemRoot: "C:\\Windows",
          PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
        },
      });
      yield* test
        .offer()
        .pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      assert.deepEqual(
        spawned.map(({ env, extendEnv }) => ({ env, extendEnv })),
        [
          {
            env: {
              SHELL: "/bin/zsh",
              SystemRoot: "C:\\Windows",
              BANNERET_PATH_DIR: test.binDir,
              BANNERET_PATH_ADD: "0",
            },
            extendEnv: false,
          },
        ],
      );
    }),
  );

  it.effect("prints on Windows the same line as install.ps1", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const installer = yield* fs.readFileString(
        path.join(import.meta.dirname, "../../../../../scripts/banneret/install-path.ps1"),
      );
      const line = installer.split("\n").find((text) => text.startsWith("$k = "))!;
      // The line's behaviour is run in scripts/banneret/install-path.test.ts.
      assert.equal(
        windowsPathCommand("C:\\Users\\o'neil\\.local\\bin"),
        line.replace("__DIR__", "C:\\Users\\o''neil\\.local\\bin"),
      );
    }),
  );

  it("uses ~/.bash_profile for bash on macOS in the printed command too", () => {
    const mac = shellPathSetup({
      directory: "/Users/me/.local/bin",
      home: "/Users/me",
      shell: "/bin/bash",
      platform: "darwin",
      configHome: undefined,
      zdotdir: undefined,
    });
    assert.equal(
      mac?.command,
      `printf '\\n%s\\n' 'export PATH="$PATH:$HOME/.local/bin"' >> ~/.bash_profile`,
    );
  });
});

/** A command updated in place: an installed runtime whose script no installer put on PATH. */
const updatedInPlace = Effect.fn("test.path_offer_updated_in_place")(function* (
  options: {
    readonly answer?: boolean | void | "never";
    readonly interactive?: boolean;
    readonly shell?: string;
    readonly launcher?: boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "bn-first-run-" });
  const runtimeDir = path.join(home, ".banneret/runtime");
  const executable = path.join(runtimeDir, "versions/0.1.1308/t3");
  yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
  yield* fs.writeFileString(executable, "", { mode: 0o755 });
  const binDir = path.join(home, ".local/bin");
  yield* fs.makeDirectory(binDir, { recursive: true });
  if (options.launcher !== false) {
    yield* fs.writeFileString(path.join(binDir, "banneret"), posixLauncherScript(executable), {
      mode: 0o755,
    });
  }
  const questions: Array<string> = [];
  const shown = yield* Deferred.make<void>();
  const prompt = {
    interactive: Effect.succeed(options.interactive ?? true),
    confirm: (message: string) =>
      Effect.suspend(() => {
        questions.push(message);
        Deferred.doneUnsafe(shown, Effect.void);
        const answer = "answer" in options ? options.answer : true;
        return answer === "never" ? Effect.never : Effect.succeed(answer);
      }),
  };
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>, env: NodeJS.ProcessEnv = {}) =>
    effect.pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.IsExecutable, true),
      Effect.provideService(HostProcess.ExecutablePath, executable),
      Effect.provideService(HostProcess.Environment, {
        PATH: "/nonexistent",
        SHELL: options.shell ?? "/bin/zsh",
        ...env,
      }),
    );
  const firstRun = (env: NodeJS.ProcessEnv = {}) => run(offerPathOnFirstRun(prompt), env);
  const read = (name: string) =>
    fs.readFileString(path.join(home, name)).pipe(Effect.orElseSucceed(() => undefined));
  const write = (name: string, contents: string) =>
    fs.writeFileString(path.join(home, name), contents);
  const asked = fs.exists(path.join(runtimeDir, "path-offer-asked"));
  return { home, binDir, questions, shown, prompt, run, firstRun, read, write, asked };
});

const pathLine = 'export PATH="$PATH:$HOME/.local/bin"';

it.layer(Layer.mergeAll(NodeServices.layer, TestConsole.layer))("first run PATH offer", (it) => {
  it.effect.skipIf(windows)("asks once, and on yes appends the folder", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace();
      assert.isTrue(yield* harness.firstRun());
      assert.isTrue(yield* harness.firstRun());
      assert.equal(harness.questions.length, 1);
      assert.include(harness.questions[0], "~/.zshrc");
      assert.equal(yield* harness.read(".zshrc"), `\n# Added by Banneret Hub\n${pathLine}\n`);
    }),
  );

  it.effect.skipIf(windows)("on no, changes no file, prints the line and does not ask again", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace({ answer: false });
      assert.isTrue(yield* harness.firstRun());
      assert.isTrue(yield* harness.firstRun());
      assert.equal(harness.questions.length, 1);
      assert.isUndefined(yield* harness.read(".zshrc"));
      assert.include(yield* output, ">> ~/.zshrc");
    }),
  );

  it.effect.skipIf(windows)("takes no answer in 30 s as no, and runs the command", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace({ answer: "never" });
      const run = yield* Effect.forkChild(harness.firstRun());
      yield* Deferred.await(harness.shown);
      yield* TestClock.adjust("31 seconds");
      assert.isTrue(yield* Fiber.join(run));
      assert.isUndefined(yield* harness.read(".zshrc"));
    }),
  );

  it.effect.skipIf(windows)("does not run the command when the person quits the question", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace({ answer: undefined });
      assert.isFalse(yield* harness.firstRun());
      assert.isUndefined(yield* harness.read(".zshrc"));
    }),
  );

  it.effect.each([
    ["nobody is at the terminal", { interactive: false }, {}],
    ["this install has no PATH command", { launcher: false }, {}],
    ["it runs inside the service", {}, { T3_BOOT_SERVICE_UNIT: "banneret-hub.service" }],
    ["it runs in an agent's thread", {}, { T3CODE_THREAD_ID: "thread-1" }],
  ] as const)("asks nothing, and keeps the question, when %s", ([, options, env]) =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace(options);
      assert.isTrue(yield* harness.firstRun(env));
      assert.deepEqual(harness.questions, []);
      assert.isFalse(yield* harness.asked);
    }),
  );

  it.effect.skipIf(windows)(
    "asks nothing again, and does not block, when the marker cannot be written",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const harness = yield* updatedInPlace();
        const runtimeDir = path.join(harness.home, ".banneret/runtime");
        // A folder that cannot be written to; opened again so the temporary home can be removed.
        yield* fs.chmod(runtimeDir, 0o555);
        yield* Effect.addFinalizer(() => fs.chmod(runtimeDir, 0o755).pipe(Effect.ignore));
        const state = { failed: false };
        const attempt = harness.firstRun().pipe(Effect.provideService(MarkerState, state));
        assert.isTrue(yield* attempt);
        assert.isTrue(state.failed);
        assert.isTrue(yield* attempt);
        assert.isUndefined(yield* harness.read(".zshrc"));
        // The question comes after the marker, so a marker that cannot be kept means no question.
        assert.deepEqual(harness.questions, []);
      }),
  );

  it.effect("asks nothing when the command is on PATH", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace();
      assert.isTrue(yield* harness.firstRun({ PATH: harness.binDir }));
      assert.deepEqual(harness.questions, []);
    }),
  );

  it.effect.skipIf(windows)("does not ask after `install` asked in the same home", () =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace({ answer: false });
      yield* harness.run(
        offerPathSetup(
          { onPath: false, shadowedBy: undefined, binDir: harness.binDir },
          harness.prompt,
        ),
      );
      assert.isTrue(yield* harness.firstRun());
      assert.equal(harness.questions.length, 1);
    }),
  );

  it.effect.each(
    (
      [
        ["a ~/.profile that never loads ~/.bashrc", "export MINE=1\n", ".profile"],
        ["a ~/.profile that loads ~/.bashrc", ". ~/.bashrc\n", ".bashrc"],
      ] as const
    ).filter(() => !windows),
  )("for Linux bash with only %s, writes where login reads", ([, profile, file]) =>
    Effect.gen(function* () {
      const harness = yield* updatedInPlace({ shell: "/bin/bash" });
      yield* harness.write(".profile", profile);
      assert.isTrue(yield* harness.firstRun());
      assert.include(harness.questions[0], `~/${file}`);
      assert.include(yield* harness.read(file), pathLine);
    }),
  );
});

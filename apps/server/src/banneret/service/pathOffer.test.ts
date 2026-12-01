import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";

import { offerPathSetup, shellPathSetup, windowsPathCommand } from "./pathOffer.ts";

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
  it.effect.each([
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
  ] as const)("on yes, appends the line for %s %s to %s", ([platform, shell, file, line]) =>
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

  it.effect("keeps what the file already has, and adds the folder last", () =>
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

  it.effect.each([
    ["no", false],
    ["quitting the prompt", undefined],
  ] as const)("on %s, changes no file and prints the line", ([, answer]) =>
    Effect.gen(function* () {
      const harness = yield* setup({ answer });
      yield* harness.write(".zshrc", "mine\n");
      assert.isTrue(yield* harness.offer());
      assert.equal(yield* harness.read(".zshrc"), "mine\n");
      assert.include(yield* output, `>> ~/.zshrc`);
    }),
  );

  it.effect("without a terminal, asks nothing, changes no file and prints the line", () =>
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

  it.effect.each([[".profile"], [".bash_login"]] as const)(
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

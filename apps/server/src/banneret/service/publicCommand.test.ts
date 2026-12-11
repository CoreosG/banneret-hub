// The commands the CLI prints for an installed runtime. Source keeps upstream's `t3`; the build
// renames it to `banneret`.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { hostShellWord, resolveHostCliHint, resolveRootCliCommand } from "../../cli/invocation.ts";
import { posixLauncherScript } from "../../cloud/pinnedRuntime.ts";

/** A path as the Linux hints here print it: quoted when it needs it, as a Windows path does. */
const word = (value: string) => hostShellWord("linux", value);

/** An installed runtime, with the PATH command the installers write: a script, not a link. */
const setup = Effect.fn("test.public_command_setup")(function* (
  options: { readonly launcher?: boolean } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "bn-public-command-" }),
  );
  const baseDir = path.join(home, ".banneret");
  const executable = path.join(baseDir, "runtime/versions/0.1.1308/t3");
  yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
  yield* fs.writeFileString(executable, "", { mode: 0o755 });
  const binDir = path.join(home, ".local/bin");
  const link = path.join(binDir, "banneret");
  yield* fs.makeDirectory(binDir, { recursive: true });
  if (options.launcher !== false) {
    yield* fs.writeFileString(link, posixLauncherScript(executable), { mode: 0o755 });
  }
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>, env: NodeJS.ProcessEnv = {}) =>
    effect.pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.IsExecutable, true),
      Effect.provideService(HostProcess.ExecutablePath, executable),
      Effect.provideService(HostProcess.Arguments, [executable, executable]),
      Effect.provideService(HostProcess.Environment, { PATH: "/nonexistent", ...env }),
    );
  return { home, baseDir, executable, binDir, link, run };
});

it.layer(NodeServices.layer)("printed commands of an installed runtime", (it) => {
  // Fakes Linux, where the ':' that splits PATH also splits a Windows temp folder at its drive letter.
  const withPosixPath = it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32");

  withPosixPath("names the command, never the version folder, when it is on PATH", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      assert.equal(
        yield* harness.run(resolveHostCliHint("service start", Option.none()), {
          PATH: harness.binDir,
        }),
        "t3 service start",
      );
    }),
  );

  it.effect("names the command by path when its folder is not on PATH", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      assert.equal(
        yield* harness.run(resolveHostCliHint("service start", Option.none())),
        `${word(harness.link)} service start`,
      );
    }),
  );

  it.effect("names the command by path inside the background service, whose PATH is its own", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      assert.equal(
        yield* harness.run(resolveHostCliHint("service start", Option.none()), {
          PATH: harness.binDir,
          T3_BOOT_SERVICE_UNIT: "t3-code.service",
        }),
        `${word(harness.link)} service start`,
      );
    }),
  );

  withPosixPath("leaves another install's command on PATH to upstream's full path", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      const fs = yield* FileSystem.FileSystem;
      const other = `${harness.home}/other`;
      yield* fs.makeDirectory(other);
      yield* fs.writeFileString(`${other}/banneret`, posixLauncherScript("/opt/other/t3"), {
        mode: 0o755,
      });
      assert.equal(
        yield* harness.run(resolveHostCliHint("service start", Option.none()), { PATH: other }),
        `${word(harness.executable)} service start`,
      );
    }),
  );

  withPosixPath("repeats --base-dir only for a home a bare command would not use", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      const hint = (baseDir: string, env: NodeJS.ProcessEnv = {}) =>
        harness.run(resolveHostCliHint("service start", Option.some(baseDir)), {
          PATH: harness.binDir,
          ...env,
        });
      assert.equal(yield* hint(harness.baseDir), "t3 service start");
      assert.equal(yield* hint(`${harness.baseDir}/`), "t3 service start");
      assert.equal(yield* hint("/srv/other"), "t3 service start --base-dir /srv/other");
      // This process's home variable names another home, so the default has to be said.
      assert.equal(
        yield* hint(harness.baseDir, { T3CODE_HOME: "/srv/other" }),
        `t3 service start --base-dir ${word(harness.baseDir)}`,
      );
      // And a home only the variable names is not what another terminal would use.
      assert.equal(
        yield* hint("/srv/other", { T3CODE_HOME: "/srv/other" }),
        "t3 service start --base-dir /srv/other",
      );
    }),
  );

  withPosixPath("gives root a command it can find", () =>
    Effect.gen(function* () {
      const harness = yield* setup();
      const root = (env: NodeJS.ProcessEnv) =>
        harness.run(resolveRootCliCommand("browser setup"), env);
      assert.equal(yield* root({}), `sudo ${word(harness.link)} browser setup`);
      assert.equal(yield* root({ PATH: harness.binDir }), 'sudo env "PATH=$PATH" t3 browser setup');
    }),
  );

  it.effect("keeps upstream's full path when this install has no command anywhere", () =>
    Effect.gen(function* () {
      const harness = yield* setup({ launcher: false });
      assert.equal(
        yield* harness.run(resolveHostCliHint("service start", Option.none())),
        `${word(harness.executable)} service start`,
      );
    }),
  );
});

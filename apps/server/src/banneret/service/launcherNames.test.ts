import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { repointLauncher } from "../../cli/update.ts";

it.layer(NodeServices.layer)("Banneret launchers", (it) => {
  it.effect("repoints a recorded Banneret Windows launcher even off PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const runtimeDir = path.join(baseDir, "runtime");
      const launcher = path.join(baseDir, "banneret.cmd");
      const launchedAs = path.join(runtimeDir, "versions", "1.0.0", "t3.exe");
      const targetEntryPath = path.join(runtimeDir, "versions", "2.0.0", "t3.exe");
      yield* fs.makeDirectory(runtimeDir);
      yield* fs.writeFileString(launcher, `@echo off\r\n"${launchedAs}" %*`);
      yield* fs.writeFileString(path.join(runtimeDir, "launchers"), `${launcher}\r\n`);

      const repointed = yield* repointLauncher({ launchedAs, baseDir, targetEntryPath });
      expect(Option.getOrUndefined(repointed)).toBe(launcher);
      expect(yield* fs.readFileString(launcher)).toBe(`@echo off\r\n"${targetEntryPath}" %*`);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
    ),
  );
});

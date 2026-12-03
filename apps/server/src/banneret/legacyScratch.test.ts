import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, type OrchestrationProjectShell } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeLegacyScratchClassifier } from "./legacyScratch.ts";

const project = (id: string, workspaceRoot: string): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: "No project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

it.layer(NodeServices.layer)("legacy scratch", (it) => {
  it.effect(
    "classifies missing roots and trailing slashes using both account and service homes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.makeTempDirectoryScoped();
        const account = path.join(temp, "account");
        const service = path.join(temp, "service");
        const configured = path.join(temp, "desktop");
        const classify = yield* makeLegacyScratchClassifier(account, configured).pipe(
          Effect.provideService(HostProcess.HomeDirectory, service),
        );
        const accountScratch = path.join(account, ".t3", "scratch");
        const projects = [
          project("account", accountScratch),
          project("service", path.join(service, ".t3", "scratch") + path.sep),
          project("desktop", path.join(configured, ".t3", "scratch")),
          project("other", path.join(temp, "other", ".t3", "scratch")),
          project("child", path.join(accountScratch, "thread")),
          project("similar", accountScratch + "-notes"),
          project("current", path.join(account, ".banneret", "scratch")),
        ];
        expect(yield* classify(projects)).toEqual([
          { ...projects[0], legacyScratch: true },
          { ...projects[1], legacyScratch: true },
          { ...projects[2], legacyScratch: true },
          ...projects.slice(3),
        ]);
        expect(yield* fs.readDirectory(temp)).toEqual([]);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "recognizes a saved canonical home through a home symlink without opening scratch",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.makeTempDirectoryScoped();
        const account = path.join(temp, "account");
        const alias = path.join(temp, "alias");
        yield* fs.makeDirectory(account);
        yield* fs.symlink(account, alias);
        const classify = yield* makeLegacyScratchClassifier(alias).pipe(
          Effect.provideService(HostProcess.HomeDirectory, alias),
        );
        const reverse = yield* makeLegacyScratchClassifier(account).pipe(
          Effect.provideService(HostProcess.HomeDirectory, account),
        );
        const canonical = project("canonical", path.join(account, ".t3", "scratch"));
        const linked = project("linked", path.join(alias, ".t3", "scratch"));
        expect(yield* classify([canonical, linked])).toEqual([
          { ...canonical, legacyScratch: true },
          { ...linked, legacyScratch: true },
        ]);
        expect(yield* reverse([linked])).toEqual([{ ...linked, legacyScratch: true }]);
        expect(yield* fs.readDirectory(account)).toEqual([]);
      }),
  );
});

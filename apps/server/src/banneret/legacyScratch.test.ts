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
  title: id,
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

it.layer(NodeServices.layer)("legacy scratch", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "uses the exact scratch path under the server account",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const classify = yield* makeLegacyScratchClassifier;
        const temp = yield* fs.makeTempDirectoryScoped();
        const home = path.join(temp, "server-home");
        const legacy = path.join(home, ".t3", "scratch");
        const sibling = path.join(home, ".T3", "Scratch");
        const otherHome = path.join(temp, "other-home", ".t3", "scratch");
        for (const root of [legacy, sibling, otherHome]) {
          yield* fs.makeDirectory(root, { recursive: true });
        }
        const projects = [
          project("legacy", legacy),
          project("sibling", sibling),
          project("other", otherHome),
        ];
        expect(yield* classify(projects, home)).toEqual([
          { ...projects[0], legacyScratch: true },
          projects[1],
          projects[2],
        ]);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "classifies scratch without writing through a symlink",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const classify = yield* makeLegacyScratchClassifier;
        const home = yield* fs.makeTempDirectoryScoped();
        const legacy = path.join(home, ".t3", "scratch");
        const hub = path.join(home, ".banneret", "scratch");
        yield* fs.makeDirectory(legacy, { recursive: true });
        yield* fs.makeDirectory(path.join(home, ".banneret"));
        yield* fs.symlink(legacy, hub);
        yield* fs.writeFileString(path.join(legacy, "existing.txt"), "keep");
        const snapshot = fs
          .readDirectory(home, { recursive: true })
          .pipe(Effect.map((names) => names.sort()));
        const before = yield* snapshot;

        const saved = project("saved", legacy);
        expect(yield* classify([saved], home)).toEqual([{ ...saved, legacyScratch: true }]);
        expect(yield* snapshot).toEqual(before);
        expect(yield* fs.readFileString(path.join(hub, "existing.txt"))).toBe("keep");
      }),
  );
});

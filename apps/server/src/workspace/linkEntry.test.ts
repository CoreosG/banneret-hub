import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { isUnchangedStandIn, linkEntry } from "./linkEntry.ts";

const refused = (method: string) =>
  Effect.fail(
    PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method }),
  );

// Windows without Developer Mode, simulated so every platform runs it: it refuses a symlink.
const onWindowsWithoutSymlinks = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: { readonly otherDrive?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* effect.pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fileSystem,
        symlink: () => refused("symlink"),
        ...(options.otherDrive ? { link: () => refused("link") } : {}),
      }),
      Effect.provideService(HostProcess.Platform, "win32"),
    );
  });

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-link-entry-" }),
  );
  const file = path.join(tmp, "AGENTS.md");
  const folder = path.join(tmp, "notes");
  yield* fileSystem.writeFileString(file, "rules\n");
  yield* fileSystem.makeDirectory(folder);
  yield* fileSystem.writeFileString(path.join(folder, "one.md"), "one\n");
  return { fileSystem, path, tmp, file, folder };
});

it.effect("links a folder with a junction, and removing it leaves the folder's files", () =>
  Effect.gen(function* () {
    const { fileSystem, path, tmp, folder } = yield* fixture;
    const link = path.join(tmp, "linked");
    yield* onWindowsWithoutSymlinks(linkEntry(folder, link));
    assert.isTrue(Option.isSome(yield* fileSystem.readLink(link).pipe(Effect.option)));
    assert.equal(yield* fileSystem.readFileString(path.join(link, "one.md")), "one\n");
    yield* fileSystem.remove(link);
    assert.equal(yield* fileSystem.readFileString(path.join(folder, "one.md")), "one\n");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([{ otherDrive: false }, { otherDrive: true }])(
  "stands a file in for a link until it differs, on another drive=$otherDrive",
  ({ otherDrive }) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, file } = yield* fixture;
      const link = path.join(tmp, "linked.md");
      yield* onWindowsWithoutSymlinks(linkEntry(file, link), { otherDrive });
      assert.equal(yield* fileSystem.readFileString(link), "rules\n");
      assert.isTrue(yield* onWindowsWithoutSymlinks(isUnchangedStandIn(link, file)));
      // An editor that saves by replacing the file leaves work only this copy holds.
      yield* fileSystem.remove(link);
      yield* fileSystem.writeFileString(link, "mine!\n");
      assert.isFalse(yield* onWindowsWithoutSymlinks(isUnchangedStandIn(link, file)));
      assert.equal(yield* fileSystem.readFileString(file), "rules\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("treats no file as a stand-in where symlinks are available", () =>
  Effect.gen(function* () {
    const { fileSystem, path, tmp, file } = yield* fixture;
    const copy = path.join(tmp, "copy.md");
    yield* fileSystem.copyFile(file, copy);
    assert.isFalse(
      yield* isUnchangedStandIn(copy, file).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

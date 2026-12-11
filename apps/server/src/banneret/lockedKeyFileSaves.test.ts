// Windows refuses to replace a file while something, such as a virus scanner, has it open. The two
// saves that hold this machine's keys and its identity wait for it, and a save that cannot finish
// leaves the old file whole.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

const refusal = () =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "rename",
    cause: Object.assign(new Error("EPERM"), { code: "EPERM" }),
  });

/** A file system that refuses the next `lock.left` renames, as Windows does for an open file. */
const lockable = () => {
  const lock = { left: 0 };
  const fileSystem = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (real) => ({
      ...real,
      rename: (from: string, to: string) =>
        Effect.suspend(() => {
          if (lock.left === 0) return real.rename(from, to);
          lock.left--;
          return Effect.fail(refusal());
        }),
    })),
  );
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-locked-save-" });
  return {
    lock,
    layer: fileSystem.pipe(
      Layer.provideMerge(config),
      Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    ),
  };
};

const bytes = (text: string) => new TextEncoder().encode(text);

const secretStore = Effect.gen(function* () {
  const store = yield* ServerSecretStore.make;
  const fs = yield* FileSystem.FileSystem;
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  const read = Effect.map(store.get("signing-key"), (found) =>
    new TextDecoder().decode(Option.getOrThrow(found)),
  );
  return { store, read, files: fs.readDirectory(secretsDir) };
});

it.live("saves a key once Windows lets go of the file", () => {
  const { lock, layer } = lockable();
  return Effect.gen(function* () {
    const { store, read, files } = yield* secretStore;
    yield* store.set("signing-key", bytes("old"));
    lock.left = 3;
    yield* store.set("signing-key", bytes("new"));
    expect(lock.left).toBe(0);
    expect(yield* read).toBe("new");
    expect(yield* files).toHaveLength(1);
  }).pipe(Effect.provideService(HostProcess.Platform, "win32"), Effect.provide(layer));
});

it.live("keeps the old key, and no half-saved copy, when the file cannot be replaced", () => {
  const { lock, layer } = lockable();
  return Effect.gen(function* () {
    const { store, read, files } = yield* secretStore;
    yield* store.set("signing-key", bytes("old"));
    lock.left = 1;
    const error = yield* store.set("signing-key", bytes("new")).pipe(Effect.flip);
    expect(error._tag).toBe("SecretStorePersistError");
    expect(yield* read).toBe("old");
    expect(yield* files).toHaveLength(1);
    // Only Windows has this kind of lock to wait out.
  }).pipe(Effect.provideService(HostProcess.Platform, "linux"), Effect.provide(layer));
});

it.live("replaces an empty machine ID file once Windows lets go of it", () => {
  const { lock, layer } = lockable();
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { stateDir, environmentIdPath } = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    // What a write cut short leaves behind.
    yield* fs.writeFileString(environmentIdPath, "");
    lock.left = 3;
    const id = yield* ServerEnvironment.ServerEnvironmentIdentity.pipe(
      Effect.flatMap((identity) => identity.getEnvironmentId),
      Effect.provide(ServerEnvironment.layerIdentity),
    );
    expect(lock.left).toBe(0);
    expect((yield* fs.readFileString(environmentIdPath)).trim()).toBe(id);
  }).pipe(Effect.provideService(HostProcess.Platform, "win32"), Effect.provide(layer));
});

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as CatalogFile from "./connectionCatalogFile.ts";

// A safeStorage that fails loudly: on macOS nothing may call it, because that is what asks for the keychain.
const keychainTouched = (what: string) => Effect.die(new Error(`safeStorage.${what} was called`));
const layerSafeStorageThatMustNotBeUsed = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
  isEncryptionAvailable: keychainTouched("isEncryptionAvailable"),
  encryptString: () => keychainTouched("encryptString"),
  decryptString: () => keychainTouched("decryptString"),
  selectedStorageBackend: keychainTouched("selectedStorageBackend"),
} as unknown as ElectronSafeStorage.ElectronSafeStorage["Service"]);

const layerFor = (baseDir: string) =>
  CatalogFile.layer.pipe(
    Layer.provideMerge(DesktopSavedEnvironments.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: baseDir,
          platform: "darwin",
          processArch: "arm64",
          appVersion: "1.2.3",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
          ),
        ),
        layerSafeStorageThatMustNotBeUsed,
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  );

const withStore = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore
    | DesktopEnvironment.DesktopEnvironment
    | FileSystem.FileSystem
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "banneret-desktop-catalog-file-test-",
    });
    return yield* effect.pipe(Effect.provide(layerFor(baseDir)));
  }).pipe(Effect.provide(NodeServices.layer));

const modeOf = (fileSystem: FileSystem.FileSystem, path: string) =>
  fileSystem.stat(path).pipe(Effect.map((info) => info.mode & 0o777));

// Runs the effect under a permissive umask, which would leave a naively written file world-readable.
const withUmask = <A, E, R>(mask: number, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => process.umask(mask)),
    () => effect,
    (previous) => Effect.sync(() => process.umask(previous)),
  );

describe("connection catalog file (macOS)", () => {
  it.effect("saves and reads the catalog without touching safeStorage", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalog = '{"schemaVersion":1,"targets":[]}';

        assert.isTrue(yield* store.set(catalog));
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
      }),
    ),
  );

  it.effect("writes the file with mode 0600 whatever the umask", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const catalogPath = environment.path.join(environment.stateDir, "connection-catalog.json");

        yield* withUmask(0o000, store.set('{"a":1}'));

        assert.strictEqual(yield* modeOf(fileSystem, catalogPath), 0o600);
      }),
    ),
  );

  it.effect("narrows an older, more open file to 0600 when it replaces it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const catalogPath = environment.path.join(environment.stateDir, "connection-catalog.json");
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(catalogPath, "{}");
        yield* fileSystem.chmod(catalogPath, 0o644);

        yield* store.set('{"a":1}');

        assert.strictEqual(yield* modeOf(fileSystem, catalogPath), 0o600);
      }),
    ),
  );

  it.effect("replaces the file atomically and leaves no temporary files", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;

        yield* store.set('{"n":1}');
        yield* store.set('{"n":2}');

        assert.deepStrictEqual(yield* fileSystem.readDirectory(environment.stateDir), [
          "connection-catalog.json",
        ]);
        assert.deepStrictEqual(yield* store.get, Option.some('{"n":2}'));
      }),
    ),
  );

  it.effect("reports no catalog when there is no file, so sign-in goes the normal way", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
    ),
  );

  it.effect("ignores a catalog upstream's safeStorage wrote, and the next save replaces it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const catalogPath = environment.path.join(environment.stateDir, "connection-catalog.json");
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(catalogPath, '{"version":1,"encryptedCatalog":"AAAA"}\n');

        assert.deepStrictEqual(yield* store.get, Option.none());
        assert.isTrue(yield* store.set('{"n":3}'));
        assert.deepStrictEqual(yield* store.get, Option.some('{"n":3}'));
      }),
    ),
  );

  it.effect("ignores a damaged file instead of failing startup", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.path.join(environment.stateDir, "connection-catalog.json"),
          "{not json",
        );

        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
    ),
  );

  it.effect("does not read legacy saved-environment secrets", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          JSON.stringify({
            version: 1,
            records: [
              {
                environmentId: "bearer-environment",
                label: "Bearer",
                httpBaseUrl: "https://bearer.example.com/",
                wsBaseUrl: "wss://bearer.example.com/",
                createdAt: "2026-06-03T00:00:00.000Z",
                lastConnectedAt: null,
                encryptedBearerToken: "AAAA",
              },
            ],
          }),
        );

        // The safeStorage in this layer dies when called, so reaching the legacy token would fail the test.
        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
    ),
  );
});

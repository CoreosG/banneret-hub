import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";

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

const layerFor = (
  baseDir: string,
  platform: NodeJS.Platform = "darwin",
  safeStorage: Layer.Layer<ElectronSafeStorage.ElectronSafeStorage> = layerSafeStorageThatMustNotBeUsed,
) =>
  CatalogFile.layer.pipe(
    Layer.provideMerge(DesktopSavedEnvironments.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: baseDir,
          platform,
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
        safeStorage,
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
  platform: NodeJS.Platform = "darwin",
  safeStorage: Layer.Layer<ElectronSafeStorage.ElectronSafeStorage> = layerSafeStorageThatMustNotBeUsed,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "banneret-desktop-catalog-file-test-",
    });
    return yield* effect.pipe(Effect.provide(layerFor(baseDir, platform, safeStorage)));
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

// A safeStorage that works and counts its calls, standing in for upstream's keychain-backed store.
const makeRecordingSafeStorage = () => {
  const calls: string[] = [];
  const layer = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.sync(() => {
      calls.push("isEncryptionAvailable");
      return true;
    }),
    encryptString: (value: string) =>
      Effect.sync(() => {
        calls.push("encryptString");
        return new TextEncoder().encode(value);
      }),
    decryptString: (value: Uint8Array) =>
      Effect.sync(() => {
        calls.push("decryptString");
        return new TextDecoder().decode(value);
      }),
    selectedStorageBackend: Effect.succeed(Option.none<string>()),
  } as unknown as ElectronSafeStorage.ElectronSafeStorage["Service"]);
  return { calls, layer };
};

describe("connection catalog file (other platforms)", () => {
  it.effect.each(["linux", "win32"] as const)(
    "keeps upstream's safeStorage store on %s",
    (platform) => {
      const { calls, layer } = makeRecordingSafeStorage();
      return withStore(
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          const catalog = '{"schemaVersion":1,"targets":[]}';

          assert.isTrue(yield* store.set(catalog));
          assert.deepStrictEqual(yield* store.get, Option.some(catalog));
          assert.include(calls, "encryptString");
          assert.include(calls, "decryptString");
        }),
        platform,
        layer,
      );
    },
  );
});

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

  it.effect.each([
    ["unparseable", '{"version":1,"catalog":"SECRET-TOKEN-1234'],
    ["wrong shape", '{"version":"SECRET-TOKEN-1234","catalog":"SECRET-TOKEN-1234"}'],
  ] as const)("logs only the error kind for a %s file, never its content", ([, contents]) => {
    const logged: string[] = [];
    const logger = Logger.make(({ message, fiber }) => {
      // inspect shows an Error's message and stack, which JSON.stringify would drop.
      logged.push(
        NodeUtil.inspect([message, fiber.getRef(References.CurrentLogAnnotations)], { depth: 8 }),
      );
    });
    return withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.path.join(environment.stateDir, "connection-catalog.json"),
          contents,
        );

        assert.deepStrictEqual(yield* store.get, Option.none());

        const text = logged.join("\n");
        assert.include(text, "Ignored a connection catalog this build cannot read.");
        assert.include(text, "errorTag");
        assert.notInclude(text, "SECRET-TOKEN");
      }),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });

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

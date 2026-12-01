// Banneret Hub: the shipped cleanup rules over the files the previous release leaves behind: a
// settings.json and no janitor state.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Settings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { make } from "./Janitor.ts";

const layer = Settings.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-seed-" })),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// Seeding touches only settings and the janitor's own file.
const startJanitor = make.pipe(
  Effect.provideService(GitVcsDriver.GitVcsDriver, {} as never),
  Effect.provideService(GitManager.GitManager, {} as never),
  Effect.provideService(TerminalManager.TerminalManager, {} as never),
  Effect.provideService(ProjectStore.ProjectStoreV2, {} as never),
  Effect.provideService(ProjectionStore.ProjectionStoreV2, {} as never),
  Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {} as never),
);

const upgrade = Effect.fnUntraced(function* (previousSettings: string | null) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  if (previousSettings !== null) {
    yield* fs.makeDirectory(path.dirname(config.settingsPath), { recursive: true });
    yield* fs.writeFileString(config.settingsPath, previousSettings);
  }
  const settings = yield* Settings.ServerSettingsService;
  const janitor = yield* startJanitor;
  yield* janitor.seedRules;
  return {
    fs,
    settings,
    janitor,
    statePath: path.join(config.stateDir, "banneret", "worktree-janitor.json"),
    rules: settings.getSettings.pipe(Effect.map((current) => current.storageCleanup)),
  };
});

const shipped = {
  worktreeOnMerge: true,
  worktreeSettledAfterDays: 0,
  worktreeAfterDays: 7,
  worktreeOnDelete: true,
  worktreeUnchanged: false,
  worktreeKeepWhen: "uncommitted-changes",
};

const test = <E>(
  name: string,
  effect: Effect.Effect<void, E, Layer.Success<typeof layer> | SqlClient.SqlClient>,
) => it.live(name, () => effect.pipe(Effect.scoped, Effect.provide(layer)));

test(
  "a fresh install ships cleanup on",
  Effect.gen(function* () {
    const world = yield* upgrade(null);
    expect(yield* world.rules).toMatchObject(shipped);
  }),
);

test(
  "settings from the previous release without cleanup rules get them, keeping the rest",
  Effect.gen(function* () {
    const world = yield* upgrade(
      '{"addProjectBaseDirectory":"/work","storageCleanup":{"logsAfterDays":30}}\n',
    );
    expect(yield* world.rules).toMatchObject({ ...shipped, logsAfterDays: 30 });
    expect((yield* world.settings.getSettings).addProjectBaseDirectory).toBe("/work");
  }),
);

test(
  "turning the rules on never lets cleanup start deleting untracked files",
  Effect.gen(function* () {
    const world = yield* upgrade('{"storageCleanup":{"worktreeKeepWhen":"tracked-changes"}}\n');
    expect(yield* world.rules).toMatchObject(shipped);
  }),
);

test(
  "rules a person turned on in the previous release stay exactly as they were",
  Effect.gen(function* () {
    const world = yield* upgrade('{"storageCleanup":{"worktreeAfterDays":30}}\n');
    expect(yield* world.rules).toMatchObject({
      worktreeAfterDays: 30,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
    });
  }),
);

test(
  "a person who turns every rule off keeps it off after a restart",
  Effect.gen(function* () {
    const world = yield* upgrade(null);
    yield* world.settings.updateSettings({
      storageCleanup: {
        worktreeAfterDays: null,
        worktreeSettledAfterDays: null,
        worktreeOnMerge: false,
        worktreeOnDelete: false,
      },
    });
    yield* (yield* startJanitor).seedRules;
    expect(yield* world.rules).toMatchObject({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
    });
  }),
);

test(
  "an unreadable state file never switches cleanup on",
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(`${config.stateDir}/banneret`, { recursive: true });
    yield* fs.writeFileString(`${config.stateDir}/banneret/worktree-janitor.json`, "{broken");
    const world = yield* upgrade(null);
    expect(yield* world.rules).toMatchObject({ worktreeAfterDays: null, worktreeOnMerge: false });
  }),
);

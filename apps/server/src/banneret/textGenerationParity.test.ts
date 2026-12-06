// The client shows the built-in text generation model through @t3tools/shared/textGenerationDefault;
// the server decides it in serverSettings.ts. They must agree on every provider state.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  isManagedDriverAllowed,
  type ManagedPolicyDocument,
  ProviderDriverKind,
  type ServerSettings,
} from "@t3tools/contracts";
import { textGenerationFallback, textGenerationRuns } from "@t3tools/shared/textGenerationDefault";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";

const layerServerSettings = (policy: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "text-generation-parity-" })),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const cursor = ProviderDriverKind.make("cursor");
const instance = (driver: ProviderDriverKind, enabled: boolean) => ({
  driver,
  enabled,
  config: {},
});

const drivers = [[claude, codex], [claude], [codex], [cursor], undefined] as const;
const providerStates = [
  { name: "nothing configured", providerInstances: {} },
  { name: "Codex off", providerInstances: { codex: instance(codex, false) } },
  { name: "Codex id on another driver", providerInstances: { codex: instance(cursor, true) } },
  { name: "Claude off", providerInstances: { claudeAgent: instance(claude, false) } },
  {
    name: "Codex and Claude off",
    providerInstances: { codex: instance(codex, false), claudeAgent: instance(claude, false) },
  },
] as const;

const cases = drivers.flatMap((allowed) => providerStates.map((state) => ({ allowed, state })));

it.effect.each(cases)(
  "shows what the server uses: $state.name, drivers $allowed",
  ({ allowed, state }) =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({ providerInstances: state.providerInstances }),
      );
      const served = (yield* (yield* ServerSettingsModule.ServerSettingsService).getSettings)
        .textGenerationModelSelection;
      const summary = allowed && {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { providers: { allowedDrivers: allowed } },
      };
      const isAllowed = (driver: ProviderDriverKind) => isManagedDriverAllowed(summary, driver);
      const stored = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: state.providerInstances,
      } as unknown as ServerSettings;
      const builtIn = stored.textGenerationModelSelection;
      const shown = textGenerationRuns(stored, builtIn, isAllowed)
        ? builtIn
        : (textGenerationFallback(stored, isAllowed) ?? builtIn);
      assert.deepEqual(
        { instanceId: shown.instanceId, model: shown.model },
        { instanceId: served.instanceId, model: served.model },
      );
    }).pipe(
      Effect.provide(
        layerServerSettings({
          schemaVersion: 1,
          organization: "Example Corp",
          ...(allowed ? { limits: { providers: { allowedDrivers: allowed } } } : {}),
        }),
      ),
    ),
);

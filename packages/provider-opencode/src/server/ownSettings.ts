// Banneret Hub: OpenCode for a session that must not load the person's own settings, which a persona
// chat asks for. It gets a server of its own, whose home and config folders are the Hub's. The data
// folder stays the person's, because it holds their sign-in; nothing writes to their settings.
// docs/hub/map/orchestrators.md, "What a persona is held to".
import type { ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";

import type { OpenCodeSettings } from "../settings.ts";
import * as OpenCodeAdapterV2 from "./adapter.ts";
import type * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCode2AdapterV2 from "./v2/adapter.ts";
import * as OpenCode2Client from "./v2/OpenCode2Client.ts";
import * as OpenCode2Server from "./v2/OpenCode2Server.ts";
import type { ProbedOpenCode } from "./versionProbe.ts";

const encodeConfig = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** The server's environment: the person's own, with every place settings come from moved. */
export function ownSettingsEnvironment(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly personHome: string;
  readonly home: string;
  /** Downloads, which every session can share. */
  readonly cache: string;
  /** The session's folder. Its instructions and skills are the only ones OpenCode is given. */
  readonly folder: string;
  readonly path: Path.Path;
}): NodeJS.ProcessEnv {
  const { environment, personHome, home, cache, folder, path } = input;
  const { OPENCODE_CONFIG: _file, OPENCODE_CONFIG_DIR: _dir, ...kept } = environment;
  const config = path.join(home, ".config");
  return {
    ...kept,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: cache,
    XDG_DATA_HOME: environment.XDG_DATA_HOME || path.join(personHome, ".local", "share"),
    // An `opencode` that mise installed is found through the person's mise config.
    MISE_CONFIG_DIR:
      environment.MISE_CONFIG_DIR ||
      path.join(environment.XDG_CONFIG_HOME || path.join(personHome, ".config"), "mise"),
    // Skips every config file and instruction file in and above the folder, so the folder's own
    // are named here.
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_CONFIG_CONTENT: encodeConfig({
      instructions: [path.join(folder, "AGENTS.md")],
      skills: { paths: [path.join(folder, ".agents", "skills")] },
    }),
  };
}

/**
 * The adapter, except that a session asking for `ownSettings` runs on an OpenCode server started for
 * it alone. A server the person runs keeps its own settings, which the Hub cannot change.
 */
export const withOwnSettings = Effect.fn("OpenCodeDriver.withOwnSettings")(function* (input: {
  readonly adapter: ProviderAdapter.ProviderAdapterV2["Service"];
  readonly instanceId: ProviderInstanceId;
  readonly settings: OpenCodeSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly resolve: Effect.Effect<ProbedOpenCode, OpenCodeRuntime.OpenCodeRuntimeError>;
}) {
  if (input.settings.serverUrl.trim().length > 0) return input.adapter;
  const host = yield* ProviderHost.ProviderHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
  const personHome =
    input.environment.HOME || input.environment.USERPROFILE || (yield* HostProcess.HomeDirectory);
  const client = yield* OpenCode2Client.make.pipe(
    Effect.provideService(HttpClient.HttpClient, yield* HttpClient.HttpClient),
  );
  const services = yield* Effect.context<
    | Effect.Services<ReturnType<typeof OpenCodeAdapterV2.makeOpenCodeAdapterV2>>
    | Exclude<
        Effect.Services<ReturnType<typeof OpenCode2Server.make>>,
        OpenCode2Client.OpenCode2Client | Scope.Scope
      >
    | Exclude<
        Effect.Services<ReturnType<typeof OpenCode2AdapterV2.make>>,
        OpenCode2Server.OpenCode2Server
      >
  >();
  const homes = path.join(
    host.paths.stateDir,
    "providers",
    "opencode",
    input.instanceId,
    "persona-home",
  );

  const adapterFor = Effect.fnUntraced(function* (folder: string) {
    yield* fileSystem.makeDirectory(homes, { recursive: true, mode: 0o700 });
    // A home for this session alone: empty at the start, and removed when the session ends.
    const home = yield* fileSystem.makeTempDirectoryScoped({
      directory: homes,
      prefix: "session-",
    });
    const environment = ownSettingsEnvironment({
      environment: input.environment,
      personHome,
      home,
      cache: path.join(homes, "cache"),
      folder,
      path,
    });
    if ((yield* input.resolve).generation !== "v2") {
      return yield* OpenCodeAdapterV2.makeOpenCodeAdapterV2({
        instanceId: input.instanceId,
        settings: input.settings,
        environment,
        ...(loggers.native === undefined ? {} : { nativeEventLogger: loggers.native }),
      });
    }
    const server = yield* OpenCode2Server.make({
      binaryPath: input.settings.binaryPath,
      serverUrl: "",
      // A server the Hub starts gets a password of its own.
      serverPassword: "",
      directory: host.paths.cwd,
      environment,
    }).pipe(Effect.provideService(OpenCode2Client.OpenCode2Client, client));
    return yield* OpenCode2AdapterV2.make(input.instanceId).pipe(
      Effect.provideService(OpenCode2Server.OpenCode2Server, server),
    );
  });

  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    ...input.adapter,
    openSession: (session) => {
      if (!session.runtimePolicy.ownSettings) return input.adapter.openSession(session);
      return Effect.gen(function* () {
        // The server lives as long as the session, not as long as the driver.
        const scope = yield* Effect.scope;
        const own = yield* adapterFor(session.runtimePolicy.cwd ?? host.paths.cwd).pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.provideContext(services),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: input.adapter.driver,
                providerSessionId: session.providerSessionId,
                cause,
              }),
          ),
        );
        return yield* own.openSession(session);
      });
    },
  };
  return adapter;
});

// Banneret Hub: `co-<id>` is the name a company's server runs under in a thread. On a machine that
// joined a company, T3's MCP settings take no new server under it, and a thread keeps the company's
// server over one saved earlier (docs/hub/map/safety.md#safeguards). With no company, as upstream.
import {
  ServerSettingsError,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import type {
  McpProviderSessionConfig,
  McpProviderSessionTools,
} from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { hasStoredCompanyJoin } from "./relay/Enrolment.ts";

const namesIn = (settings: ServerSettings) =>
  new Set(
    [settings, ...Object.values(settings.projectSettingsOverrides)].flatMap((scope) =>
      Object.keys(scope?.mcpServers ?? {}),
    ),
  );

/** The names a patch saves a server under, for the environment or for a project. */
const savedBy = (patch: ServerSettingsPatch) =>
  [patch, ...Object.values(patch.projectSettingsOverrides ?? {})].flatMap((scope) =>
    Object.entries(scope?.mcpServers ?? {}).flatMap(([name, server]) =>
      server === null ? [] : [name],
    ),
  );

/**
 * A thread's own servers without those holding a name the Hub adds one under. Providers merge by
 * name, so such a server would take the company's place and skip the Hub's checks.
 */
export const withoutHubNames = (
  tools: McpProviderSessionTools,
  hub: McpProviderSessionConfig["soloPlugins"],
): McpProviderSessionTools => {
  const taken = hub?.pluginClaude ?? {};
  // The fingerprint stays that of what was resolved, which is what a later prepare compares.
  return tools.servers.some((server) => Object.hasOwn(taken, server.name))
    ? { ...tools, servers: tools.servers.filter((server) => !Object.hasOwn(taken, server.name)) }
    : tools;
};

export const layer = Layer.effect(
  ServerSettingsService,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const { settingsPath, stateDir } = yield* ServerConfig.ServerConfig;
    const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

    // A name already saved anywhere stays editable, so a server saved earlier keeps working.
    const requireAllowedNames = Effect.fn("Banneret.requireAllowedServerNames")(function* (
      saved: ReadonlyArray<string>,
    ) {
      const reserved = saved.filter((name) => name.startsWith("co-"));
      if (reserved.length === 0) return;
      const had = namesIn(yield* settings.getSettings);
      if (reserved.every((name) => had.has(name))) return;
      if (!(yield* hasStoredCompanyJoin(stateDir).pipe(Effect.provideContext(files)))) return;
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "use-reserved-server-name",
      });
    });

    return ServerSettingsService.of({
      ...settings,
      updateSettings: Effect.fn("Banneret.updateSettings")(function* (patch) {
        yield* requireAllowedNames(savedBy(patch));
        return yield* settings.updateSettings(patch);
      }),
      updateProviderInstance: Effect.fn("Banneret.updateProviderInstance")(
        function* (mutation, patch) {
          yield* requireAllowedNames(savedBy(patch ?? {}));
          return yield* settings.updateProviderInstance(mutation, patch);
        },
      ),
      updateProjectMcpServer: Effect.fn("Banneret.updateProjectMcpServer")(
        function* (projectId, name, server) {
          yield* requireAllowedNames(server === null ? [] : [name]);
          return yield* settings.updateProjectMcpServer(projectId, name, server);
        },
      ),
    });
  }),
);

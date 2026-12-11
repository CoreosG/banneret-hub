import { featureEnabled } from "../Features.ts";
import { isLinkedThread } from "../linkedThread.ts";
import type {
  BanneretWorkspace,
  OrchestrationV2AppThread,
  EnvironmentId,
  ThreadId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ServerConfig } from "../../config.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import { EMPTY_MCP_PROVIDER_SESSION_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { threadWorkspace } from "./workspace.ts";
import { readPlugins } from "./registry.ts";
import {
  forgetLaunch,
  hasCompanyEntry,
  markCompanyEntry,
  ownAntigravityCopies,
  ownOpenCodeCopies,
  recordLaunch,
  type OwnServer,
} from "../sources/ownCopies.ts";
import { sourcesFor, type ThreadSource } from "../sources/ThreadSources.ts";

export const threadPlugins = Effect.fn("SoloPlugins.thread")(function* (
  threadId: ThreadId,
  environmentId: EnvironmentId,
) {
  const thread = yield* (yield* ProjectionStoreV2).getThread(threadId);
  if (!thread || !offersPlugins(thread)) return null;
  const workspace = yield* threadWorkspace(thread.id, thread.projectId, environmentId);
  const owner = workspace?.owner;
  const origin = owner?.relay?.origin;
  const available =
    (yield* featureEnabled("plugins", origin, owner?.id)) &&
    (origin === undefined || (yield* featureEnabled("providerIntegrations", origin)));
  const plugins: ReadonlyArray<ThreadPlugin> = available ? yield* pluginsForOwner(owner) : [];
  return { owner, available, plugins };
});
/** A Solo plugin, or with `company` set, a company source of an Enterprise workspace. */
export type ThreadPlugin =
  | (Effect.Success<ReturnType<typeof readPlugins>>[number] & { readonly company?: undefined })
  | ThreadSource;
const offersPlugins = (thread: OrchestrationV2AppThread) =>
  !thread.guestShare && !isLinkedThread(thread) && !thread.deletedAt && !thread.archivedAt;

const pluginsForOwner = Effect.fn(function* (owner: BanneretWorkspace | undefined) {
  if (!(yield* featureEnabled("plugins", owner?.relay?.origin, owner?.id))) return [];
  if (owner?.kind === "solo") return yield* readPlugins(owner.id);
  if (owner?.relay && (yield* featureEnabled("providerIntegrations", owner.relay.origin)))
    return yield* sourcesFor(owner.relay.origin);
  return [];
});

export const pluginsForThread = Effect.fn(function* (
  thread: OrchestrationV2AppThread,
  environmentId: EnvironmentId,
) {
  if (!thread || !offersPlugins(thread)) return [] as ReadonlyArray<ThreadPlugin>;
  const workspace = yield* threadWorkspace(thread.id, thread.projectId, environmentId);
  const plugins: ReadonlyArray<ThreadPlugin> = yield* pluginsForOwner(workspace?.owner);
  return plugins;
});

const sessionPlugins = Effect.fn(function* (threadId: ThreadId, environmentId: EnvironmentId) {
  const thread = yield* (yield* ProjectionStoreV2).getThread(threadId);
  const workspace = yield* threadWorkspace(thread.id, thread.projectId, environmentId);
  const plugins: ReadonlyArray<ThreadPlugin> = offersPlugins(thread)
    ? yield* pluginsForOwner(workspace?.owner).pipe(Effect.orElseSucceed(() => []))
    : [];
  return {
    companyWorkspace: workspace === null || workspace.owner?.kind === "enterprise",
    companyOwned: workspace?.owner?.kind === "enterprise",
    plugins,
  };
});

export const revokeInstance = (
  registry: Registry.McpSessionRegistry["Service"],
  instanceId: ProviderInstanceId,
) => registry.revokeMatching((caller) => caller.providerInstanceId === instanceId);

export type McpSessionRegistry = Registry.McpSessionRegistry;
export const McpSessionRegistry = Effect.gen(function* () {
  const registry = yield* Registry.McpSessionRegistry;
  const issue = Effect.fnUntraced(function* (request: Registry.McpCredentialRequest) {
    if (!isOutsideThread(request.threadId)) return yield* registry.issue(request);
    const issued = yield* registry.issue({ ...request, browserToolsAvailable: false });
    return {
      config: { ...issued.config, soloPlugins: {}, tools: EMPTY_MCP_PROVIDER_SESSION_TOOLS },
    };
  });
  const project = yield* Effect.serviceOption(ProjectService);
  const config = yield* Effect.serviceOption(ServerConfig);
  const path = yield* Effect.serviceOption(Path.Path);
  const random = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  if (
    Option.isNone(project) ||
    Option.isNone(config) ||
    Option.isNone(path) ||
    Option.isNone(random)
  )
    return { ...registry, issue };
  const services = yield* Effect.context<
    import("effect/FileSystem").FileSystem | ProjectionStoreV2
  >();
  return {
    ...registry,
    issue: Effect.fn("SoloPlugins.issue")(function* (request: Registry.McpCredentialRequest) {
      const issued = yield* issue(request);
      if (isOutsideThread(request.threadId)) return issued;
      const session = issued.config;
      const { companyWorkspace, companyOwned, plugins } = yield* sessionPlugins(
        request.threadId,
        session.environmentId,
      ).pipe(
        Effect.provideService(ProjectService, project.value),
        Effect.provideService(ServerConfig, config.value),
        Effect.provideService(Path.Path, path.value),
        Effect.provideService(SecureRandom.SecureRandom, random.value),
        Effect.provideContext(services),
        Effect.orElseSucceed(() => ({ companyWorkspace: true, companyOwned: false, plugins: [] })),
      );
      forgetLaunch(request.threadId);
      const servers = plugins.map(({ manifest, company }) => {
        const url = new URL("/banneret/plugins/" + manifest.source, session.endpoint).href;
        const headers = { Authorization: session.authorizationHeader };
        /** Lets a launch find the person's own copies of this source (ownCopies.ts). */
        const standsFor = <T extends object>(entry: T) =>
          company
            ? markCompanyEntry(entry, {
                threadId: request.threadId,
                sourceId: company.id,
                url: company.url,
              })
            : entry;
        return {
          // A company source keeps the `co-<source>` name the join file and task linking use.
          name: company ? manifest.source : "banneret-plugin-" + manifest.source,
          claude: standsFor({ type: "http" as const, url, headers }),
          codex: standsFor({ url, http_headers: headers }),
        };
      });
      const claude = Object.fromEntries(servers.map((s) => [s.name, s.claude]));
      return {
        config: {
          ...session,
          soloPlugins: {
            pluginClaude: claude,
            pluginCodex: Object.fromEntries(servers.map((s) => ["mcp_servers." + s.name, s.codex])),
            pluginCursor: claude,
            pluginOpenCode: claude,
            pluginAntigravity: claude,
            companyWorkspace,
            companyOwned,
            ...(hasCompanyEntry(claude)
              ? {
                  switchOffInOpenCode: (own: ReadonlyArray<OwnServer>, canSwitchOff: boolean) => {
                    const found = ownOpenCodeCopies(claude, own);
                    recordLaunch(
                      request.threadId,
                      "OpenCode",
                      found.copies.map((copy) => ({ ...copy, off: canSwitchOff })),
                    );
                    return canSwitchOff ? found.names : [];
                  },
                  switchOffInAntigravity: (
                    declared: ReadonlyArray<OwnServer>,
                    loaded: ReadonlyArray<OwnServer>,
                  ) => {
                    const found = ownAntigravityCopies(claude, declared, loaded);
                    recordLaunch(request.threadId, "Antigravity", found.copies, found.renamed);
                    return found;
                  },
                }
              : {}),
          },
        },
      };
    }),
  };
});

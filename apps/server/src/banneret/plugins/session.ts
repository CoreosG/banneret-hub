import { featureEnabled, readCompanyPolicy } from "../Features.ts";
import { isLinkedThread } from "../linkedThread.ts";
import {
  banneretFeatureEnabled,
  banneretFeatureValue,
  type BanneretWorkspace,
  type OrchestrationV2AppThread,
  type EnvironmentId,
  type ThreadId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { isPersonaChatThread } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ServerConfig } from "../../config.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import { EMPTY_MCP_PROVIDER_SESSION_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { threadOwner, threadWorkspace } from "./workspace.ts";
import { readPlugins } from "./registry.ts";
import {
  everyOwnName,
  forgetLaunch,
  hasCompanyEntry,
  markCompanyEntry,
  markUnchecked,
  ownAntigravityCopies,
  ownOpenCodeCopies,
  recordLaunch,
  type OwnServer,
} from "../sources/ownCopies.ts";
import { loadSourcesFor, sourcesFor, type ThreadSource } from "../sources/ThreadSources.ts";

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
  const plugins: ReadonlyArray<ThreadPlugin> = available
    ? yield* pluginsForOwner(owner, sourcesFor)
    : [];
  return { owner, available, plugins };
});
/** A Solo plugin, or with `company` set, a company source of an Enterprise workspace. */
export type ThreadPlugin =
  | (Effect.Success<ReturnType<typeof readPlugins>>[number] & { readonly company?: undefined })
  | ThreadSource;
const offersPlugins = (thread: OrchestrationV2AppThread) =>
  !thread.guestShare && !isLinkedThread(thread) && !thread.deletedAt && !thread.archivedAt;

const pluginsForOwner = Effect.fn(function* <E, R>(
  owner: BanneretWorkspace | undefined,
  companyServers: (relayOrigin: string) => Effect.Effect<ReadonlyArray<ThreadSource>, E, R>,
) {
  if (!(yield* featureEnabled("plugins", owner?.relay?.origin, owner?.id))) return [];
  if (owner?.kind === "solo") return yield* readPlugins(owner.id);
  if (owner?.relay && (yield* featureEnabled("providerIntegrations", owner.relay.origin)))
    return yield* companyServers(owner.relay.origin);
  return [];
});

export const pluginsForThread = Effect.fn(function* (
  thread: OrchestrationV2AppThread,
  environmentId: EnvironmentId,
) {
  if (!thread || !offersPlugins(thread)) return [] as ReadonlyArray<ThreadPlugin>;
  const workspace = yield* threadWorkspace(thread.id, thread.projectId, environmentId);
  const plugins: ReadonlyArray<ThreadPlugin> = yield* pluginsForOwner(workspace?.owner, sourcesFor);
  return plugins;
});

class CompanyPolicyUnreadable extends Schema.TaggedError<CompanyPolicyUnreadable>()(
  "CompanyPolicyUnreadable",
  { relayOrigin: Schema.String, unreadable: Schema.Literals(["featurePolicy", "savedJoin"]) },
) {}

/**
 * Whether the company's locks leave its servers on for a new session. Fails when its feature policy
 * cannot be read. Reads the enrolment, because `Features` is provided above the layer that issues
 * sessions; so a person's own feature switches do not apply here.
 */
const companyAllowsServers = Effect.fn(function* (relayOrigin: string) {
  const { damaged, policy } = yield* readCompanyPolicy(relayOrigin);
  if (policy === null)
    return yield* new CompanyPolicyUnreadable({
      relayOrigin,
      unreadable: damaged ? "savedJoin" : "featurePolicy",
    });
  return (["plugins", "providerIntegrations"] as const).every((feature) =>
    banneretFeatureEnabled(feature, (key) => banneretFeatureValue(key, policy, undefined)),
  );
});

/**
 * What a new agent session gets. `company` is true for a company workspace and for a thread whose
 * owner cannot be told. Fails when that company's policy or servers cannot be looked up.
 */
const sessionPlugins = Effect.fn(function* (threadId: ThreadId, environmentId: EnvironmentId) {
  // A persona chat gets T3's own MCP server only, which offers it the persona's tools. Counting it
  // as unchecked switches off every server of the person's, in settings or in the agent's config.
  if (isPersonaChatThread(threadId)) return { company: true, plugins: [], unchecked: true };
  const thread = yield* (yield* ProjectionStoreV2).getThread(threadId);
  // Not `threadWorkspace`: a broken orchestrator file says nothing about who owns the thread.
  const found = yield* threadOwner(thread.id, thread.projectId, environmentId);
  const company = found === null || found.owner?.kind === "enterprise";
  const relay = found?.owner?.relay;
  const offered =
    offersPlugins(thread) && (relay === undefined || (yield* companyAllowsServers(relay.origin)));
  const lookup = offered ? pluginsForOwner(found?.owner, loadSourcesFor) : Effect.succeed([]);
  // A personal chat goes on without plugins that cannot be read.
  const plugins: ReadonlyArray<ThreadPlugin> = yield* company
    ? lookup
    : lookup.pipe(Effect.orElseSucceed(() => []));
  return { company, plugins, unchecked: false };
});

export const revokeInstance = (
  registry: Registry.McpSessionRegistry["Service"],
  instanceId: ProviderInstanceId,
) => registry.revokeMatching((caller) => caller.providerInstanceId === instanceId);

export type McpSessionRegistry = Registry.McpSessionRegistry;
export const McpSessionRegistry = Effect.gen(function* () {
  const registry = yield* Registry.McpSessionRegistry;
  const issue = Effect.fnUntraced(function* (request: Registry.McpCredentialRequest) {
    if (isPersonaChatThread(request.threadId)) {
      const issued = yield* registry.issue({ ...request, browserToolsAvailable: false });
      const tools = issued.config.tools ?? EMPTY_MCP_PROVIDER_SESSION_TOOLS;
      return { config: { ...issued.config, tools: { ...tools, servers: [] } } };
    }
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
      const { company, plugins, unchecked } = yield* sessionPlugins(
        request.threadId,
        session.environmentId,
      ).pipe(
        Effect.provideService(ProjectService, project.value),
        Effect.provideService(ServerConfig, config.value),
        Effect.provideService(Path.Path, path.value),
        Effect.provideService(SecureRandom.SecureRandom, random.value),
        Effect.provideContext(services),
        // Fails closed: a thread that cannot be looked up gets a company's limits, and since no
        // copy of a company server can be told apart, none of the person's servers.
        Effect.catch((error) =>
          Effect.logWarning(
            "Could not look up a thread's company servers, so its agent starts with company limits and without the person's MCP servers",
            { threadId: request.threadId, error },
          ).pipe(Effect.as({ company: true, plugins: [], unchecked: true })),
        ),
      );
      forgetLaunch(request.threadId);
      if (unchecked) markUnchecked(request.threadId);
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
            companyWorkspace: company,
            companyOwned: company,
            ...(unchecked
              ? {
                  switchOffInOpenCode: (own: ReadonlyArray<OwnServer>, canSwitchOff: boolean) =>
                    canSwitchOff ? everyOwnName(own) : [],
                  switchOffInAntigravity: (
                    declared: ReadonlyArray<OwnServer>,
                    loaded: ReadonlyArray<OwnServer>,
                  ) => ({
                    servers: {},
                    leaveOut: everyOwnName(declared),
                    refuse: everyOwnName(loaded),
                  }),
                }
              : hasCompanyEntry(claude)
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

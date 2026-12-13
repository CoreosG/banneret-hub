import { featureEnabled, readCompanyPolicy } from "../Features.ts";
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
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ServerConfig } from "../../config.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import { isPersonaSession, notePersonaLineage } from "../personas/narrowing.ts";
import { EMPTY_MCP_PROVIDER_SESSION_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { threadOwner, threadWorkspace } from "./workspace.ts";
import { readPlugins, soloPluginRevision } from "./registry.ts";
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
  if (!workspace || isPersonaSession(threadId) || isOutsideThread(threadId)) return null;
  const owner = workspace.owner;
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
  if (!owner) return yield* readPlugins({ kind: "default" });
  if (owner.kind === "solo") return yield* readPlugins(owner.id);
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
  if (!workspace || isPersonaSession(thread.id) || isOutsideThread(thread.id)) return [];
  const plugins: ReadonlyArray<ThreadPlugin> = yield* pluginsForOwner(workspace.owner, sourcesFor);
  return plugins;
});

/** The name a plugin's server runs under in a thread. */
const serverName = ({ manifest, company }: ThreadPlugin) =>
  // A company source keeps the `co-<source>` name the join file and task linking use.
  company ? manifest.source : "banneret-plugin-" + manifest.source;

/** Lets a launch find the person's own copies of a company source (ownCopies.ts). */
const standingFor = <T extends object>(threadId: ThreadId, { company }: ThreadPlugin, entry: T) =>
  company ? markCompanyEntry(entry, { threadId, sourceId: company.id, url: company.url }) : entry;

class CompanyPolicyUnreadable extends Schema.TaggedError<CompanyPolicyUnreadable>()(
  "CompanyPolicyUnreadable",
  { relayOrigin: Schema.String, unreadable: Schema.Literals(["featurePolicy", "savedJoin"]) },
) {}

/**
 * Fails when the company's feature policy cannot be read: it did not parse or verify, or the saved
 * join that holds it is damaged. The feature switches alone would only turn the company's servers
 * off, and leave the person's copies on.
 */
const requireCompanyPolicy = Effect.fn(function* (relayOrigin: string) {
  const { damaged, policy } = yield* readCompanyPolicy(relayOrigin);
  if (policy === null)
    return yield* new CompanyPolicyUnreadable({
      relayOrigin,
      unreadable: damaged ? "savedJoin" : "featurePolicy",
    });
});

/**
 * What a new agent session gets. `company` is true for a company workspace and for a thread whose
 * owner cannot be told. Fails when that company's policy or servers cannot be looked up.
 */
const sessionPlugins = Effect.fn(function* <E, R>(
  threadId: ThreadId,
  readThread: Effect.Effect<OrchestrationV2AppThread, E, R>,
  environmentId: EnvironmentId,
) {
  // A persona chat gets T3's own MCP server only, which offers it the persona's tools. Counting it
  // as unchecked switches off every server of the person's, in settings or in the agent's config.
  const persona = { company: true, plugins: [], unchecked: true };
  if (isPersonaSession(threadId)) return persona;
  const thread = yield* readThread;
  notePersonaLineage(thread);
  if (isPersonaSession(threadId)) return persona;
  // Not `threadWorkspace`: a broken orchestrator file says nothing about who owns the thread.
  const found = yield* threadOwner(thread.id, thread.projectId, environmentId);
  const company = found === null || found.owner?.kind === "enterprise";
  const relay = found?.owner?.relay;
  if (relay && offersPlugins(thread)) yield* requireCompanyPolicy(relay.origin);
  const lookup =
    found && offersPlugins(thread)
      ? pluginsForOwner(found?.owner, loadSourcesFor)
      : Effect.succeed([]);
  // A personal chat goes on without plugins that cannot be read.
  const plugins: ReadonlyArray<ThreadPlugin> = yield* company
    ? lookup
    : lookup.pipe(Effect.orElseSucceed(() => []));
  return { company, plugins, unchecked: false };
});

/**
 * The servers the Hub adds to a thread's new agent session, by name, without a session's address or
 * token. Null where such a session gets none of the person's servers: a persona chat, a thread from
 * outside, or one whose company servers cannot be looked up.
 */
export const serversAddedTo = Effect.fn(
  function* (thread: OrchestrationV2AppThread, environmentId: EnvironmentId) {
    if (isOutsideThread(thread.id)) return null;
    const { plugins, unchecked } = yield* sessionPlugins(
      thread.id,
      Effect.succeed(thread),
      environmentId,
    );
    if (unchecked) return null;
    return Object.fromEntries(
      plugins.map((plugin) => [serverName(plugin), standingFor(thread.id, plugin, {})]),
    );
  },
  Effect.orElseSucceed(() => null),
);

export const revokeInstance = (
  registry: Registry.McpSessionRegistry["Service"],
  instanceId: ProviderInstanceId,
) => registry.revokeMatching((caller) => caller.providerInstanceId === instanceId);

export type McpSessionRegistry = Registry.McpSessionRegistry;
export const McpSessionRegistry = Effect.gen(function* () {
  const registry = yield* Registry.McpSessionRegistry;
  const issue = Effect.fnUntraced(function* (request: Registry.McpCredentialRequest) {
    if (isPersonaSession(request.threadId)) {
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
      // First: a persona's subagent or fork is told apart by its thread, not by its id.
      yield* Effect.flatMap(ProjectionStoreV2, (store) => store.getThread(request.threadId)).pipe(
        Effect.map((thread) => thread && notePersonaLineage(thread)),
        Effect.provideContext(services),
        Effect.ignoreCause,
      );
      const issued = yield* issue(request);
      if (isOutsideThread(request.threadId)) return issued;
      const session = issued.config;
      const initial = soloPluginRevision();
      const load = sessionPlugins(
        request.threadId,
        Effect.flatMap(ProjectionStoreV2, (store) => store.getThread(request.threadId)),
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
      const { company, plugins, unchecked } = yield* load;
      forgetLaunch(request.threadId);
      if (unchecked) markUnchecked(request.threadId);
      const serverFor = (plugin: ThreadPlugin) => {
        const url = new URL("/banneret/plugins/" + plugin.manifest.source, session.endpoint).href;
        const headers = {
          Authorization: session.authorizationHeader,
          ...(plugin.company?.revision && { "x-banneret-grant": plugin.company.revision }),
        };
        return {
          name: serverName(plugin),
          claude: standingFor(request.threadId, plugin, { type: "http" as const, url, headers }),
          codex: standingFor(request.threadId, plugin, { url, http_headers: headers }),
        };
      };
      const servers = plugins.map(serverFor);
      const claude = Object.fromEntries(servers.map((s) => [s.name, s.claude]));
      return {
        config: {
          ...session,
          soloPlugins: {
            pluginClaude: claude,
            ...(!company &&
              !unchecked && {
                liveSolo: {
                  initial,
                  revision: soloPluginRevision,
                  read: Effect.map(load, (next) => {
                    if (next.company || next.unchecked || isOutsideThread(request.threadId))
                      return {};
                    return Object.fromEntries(
                      next.plugins.map(serverFor).map((s) => [s.name, s.claude]),
                    );
                  }),
                },
              }),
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

import { ServerConfig as OutsideServerConfig } from "../../config.ts";
import { isOutsideThread, readOutsideBinding } from "../sandbox/OutsideThread.ts";
import { readScratchWorkspaceId } from "../ScratchOwnership.ts";
import { Features, toolsFeatureEnabled } from "../Features.ts";
// Banneret Hub: which company an agent thread works for (docs/banneret/agents.md). A thread does when its
// project belongs to an Enterprise workspace whose relay this machine has joined. Everything here is read from
// local state: threads, projects, the workspaces file, the enrolment and the feed's last capabilities. So a
// Solo thread, or a machine that never joined, makes no relay call.
import {
  BANNERET_AGENT_TOOLS,
  PROVIDER_TASK_TOOLS,
  type ElsewhereOwners,
  OrchestratorMcpFailure,
  capabilityContradictsName,
  mcpToolCapability,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";
import { BanneretRelayFeed, type RelayMcpTool } from "../relay/RelayFeed.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { readDesignations } from "../OrchestratorState.ts";
import * as Workspaces from "../Workspaces.ts";

export interface AgentRelay {
  readonly relayOrigin: string;
  readonly company: string;
  /** The person the relay knows this machine as; every lease write is checked against it. */
  readonly me: { readonly login: string; readonly permissions: readonly string[] };
  readonly projectId: ProjectId;
}

/** Every tools/list asks once per agent tool, so the offer is kept this long per thread. */
const OFFER_TTL = Duration.seconds(15);

const AGENT_TOOL_NAMES: ReadonlySet<string> = new Set(BANNERET_AGENT_TOOLS);

/**
 * The agent tools the relay enables for this person: named in `mcpTools`, with the required permission.
 * Task adapters can answer the common task and lease tools when the relay lists them.
 */
export const offeredTools = (
  mcpTools: ReadonlyArray<RelayMcpTool>,
  permissions: readonly string[],
  elsewhere: ElsewhereOwners | null = null,
): ReadonlySet<string> =>
  new Set(
    mcpTools
      .filter((tool) => {
        const capability = mcpToolCapability(tool);
        const owner = capability && elsewhere?.[capability];
        const providerTaskTool =
          capability === "tasks" &&
          owner &&
          owner.owner === "external" &&
          owner.leases !== "unsupported" &&
          PROVIDER_TASK_TOOLS.has(tool.name);
        return (
          AGENT_TOOL_NAMES.has(tool.name) &&
          !capabilityContradictsName(tool) &&
          (!owner || providerTaskTool) &&
          // A hand-off passes on a Banneret lease, so it needs tasks as well as chat.
          !(tool.name === "banneret_handoff_offer" && elsewhere?.tasks) &&
          (!tool.requires || permissions.includes(tool.requires))
        );
      })
      .map((tool) => tool.name),
  );

/** Offer inputs as one comparable string. */
const inputsKey = (inputs: ReadonlyArray<unknown>) => JSON.stringify(inputs);

const readFailed = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Could not read this thread's workspace. Try again.",
  });

export class BanneretAgentRelays extends Context.Service<
  BanneretAgentRelays,
  {
    /** The company the thread works for, read now; null for a Solo thread or a relay not joined. */
    readonly workspaceScope: (
      threadId: ThreadId,
    ) => Effect.Effect<
      { origin: string | undefined; workspaceId: string | undefined },
      OrchestratorMcpFailure
    >;
    readonly workspaceRelay: (
      threadId: ThreadId,
    ) => Effect.Effect<string | null | undefined, OrchestratorMcpFailure>;
    /** The relay of a named project in a company workspace. */
    readonly projectRelay: (
      projectId: ProjectId,
    ) => Effect.Effect<string | undefined, OrchestratorMcpFailure>;
    readonly forThread: (
      threadId: ThreadId,
    ) => Effect.Effect<AgentRelay | null, OrchestratorMcpFailure>;
    /** What Banneret does not own at the thread's company, read now. Null also on any error. */
    readonly elsewhere: (threadId: ThreadId) => Effect.Effect<ElsewhereOwners | null>;
    /** The agent tools offered to the thread, kept briefly. Never fails: on any error nothing is offered. */
    readonly offered: (threadId: ThreadId) => Effect.Effect<ReadonlySet<string>>;
    /**
     * What every offer on this machine is computed from, read from local state only: each Enterprise
     * workspace's relay and projects, its enrolment, and its `mcpTools` once joined. When it changes, an offer
     * may have changed. Undefined when it could not be read.
     */
    readonly offerInputs: Effect.Effect<string | undefined>;
    /** Drops every kept offer, so the next list reads the current one. */
    readonly forgetOffers: Effect.Effect<void>;
  }
>()("t3/banneret/agents/AgentRelays/BanneretAgentRelays") {}

export const makeThreadRelayResolvers = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(OutsideServerConfig);
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const enrolment = yield* BanneretEnrolment;
  const folders = yield* ManagedProjectFolders;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof Workspaces.list>>>();

  const findWorkspace = Effect.fn("BanneretAgentRelays.findWorkspace")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* threads.getThreadShell(threadId);
    if (thread === null) return undefined;
    const project = yield* projects.getShell(thread.projectId);
    if (Option.isNone(project)) return undefined;
    const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
    if (isOutsideThread(threadId)) {
      if (Option.isNone(config)) return undefined;
      const binding = yield* readOutsideBinding(config.value.stateDir, threadId);
      const workspace = workspaces.find(
        (item) =>
          !item.deleted && item.kind === "enterprise" && item.relay?.origin === binding.relayOrigin,
      );
      return workspace ? { workspace, projectId: thread.projectId } : undefined;
    }
    const owner = ownerOf(ownersByKey(workspaces), project.value, environmentId);
    let workspace = owner ?? undefined;
    if (
      !workspace &&
      owner !== null &&
      !thread.archivedAt &&
      !thread.deletedAt &&
      (yield* folders.isScratchProject(thread.projectId))
    ) {
      const workspaceId = yield* readScratchWorkspaceId(threadId).pipe(
        Effect.provideContext(context),
      );
      workspace = workspaces.find(
        (w) => !w.deleted && w.kind === "enterprise" && w.id === workspaceId,
      );
    }
    return workspace ? { workspace, projectId: thread.projectId } : undefined;
  }, Effect.mapError(readFailed));

  const workspaceScope = Effect.fn("BanneretAgentRelays.workspaceScope")(function* (
    threadId: ThreadId,
  ) {
    const found = yield* findWorkspace(threadId);
    return {
      origin: found?.workspace.relay?.origin,
      workspaceId: found?.workspace.id,
    };
  });

  const workspaceRelay = Effect.fn("BanneretAgentRelays.workspaceRelay")(function* (
    threadId: ThreadId,
  ) {
    const found = yield* findWorkspace(threadId);
    if (found?.workspace.kind === "solo") return null;
    return found?.workspace.relay?.origin;
  });

  const forThread = Effect.fn("BanneretAgentRelays.forThread")(function* (threadId: ThreadId) {
    const found = yield* findWorkspace(threadId);
    const relay = found?.workspace.relay;
    if (!found || !relay) return null;
    const { projectId } = found;
    const view = yield* enrolment.status(relay.origin);
    if (view.state !== "configured" || view.me === undefined) return null;
    return {
      relayOrigin: view.relayOrigin,
      company: view.displayName ?? relay.displayName,
      me: view.me,
      projectId,
    } satisfies AgentRelay;
  });
  /** The relay of the company this project belongs to; undefined for a solo, scratch or unknown project. */
  const projectRelay = Effect.fn("BanneretAgentRelays.projectRelay")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects.getShell(projectId);
    if (Option.isNone(project)) return undefined;
    const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
    const owner = ownerOf(ownersByKey(workspaces), project.value, environmentId);
    return owner?.kind === "enterprise" ? owner.relay?.origin : undefined;
  }, Effect.mapError(readFailed));
  /** The company workspace a project belongs to, for the usage guard's per-workspace fallbacks. */
  const projectWorkspaceId = Effect.fn("BanneretAgentRelays.projectWorkspaceId")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects.getShell(projectId);
    if (Option.isNone(project)) return undefined;
    const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
    const owner = ownerOf(ownersByKey(workspaces), project.value, environmentId);
    return owner?.id;
  }, Effect.mapError(readFailed));
  return { forThread, workspaceRelay, workspaceScope, projectRelay, projectWorkspaceId };
});

export const layer = Layer.effect(
  BanneretAgentRelays,
  Effect.gen(function* () {
    const { forThread, workspaceRelay, workspaceScope, projectRelay } =
      yield* makeThreadRelayResolvers;
    const features = yield* Features;
    const feed = yield* BanneretRelayFeed;
    const enrolment = yield* BanneretEnrolment;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof Workspaces.list>>>();
    const lookupOffer = Effect.fn("BanneretAgentRelays.lookupOffer")(
      function* (threadId: ThreadId) {
        const relay = yield* forThread(threadId);
        if (relay === null) return new Set<string>();
        const tools = yield* feed.mcpTools(relay.relayOrigin);
        return tools === null
          ? new Set<string>()
          : offeredTools(tools, relay.me.permissions, yield* feed.elsewhere(relay.relayOrigin));
      },
      // A failed offer must hide the tools, never fail the list request that asked.
      Effect.catchCause((cause) =>
        Effect.logWarning("Banneret agent offer failed", cause).pipe(Effect.as(new Set<string>())),
      ),
    );
    const offers = yield* Cache.make({
      capacity: 1_000,
      timeToLive: OFFER_TTL,
      lookup: lookupOffer,
    });
    const offered = Effect.fn("BanneretAgentRelays.offered")(function* (threadId: ThreadId) {
      const tools = yield* Cache.get(offers, threadId);
      if (tools.size === 0) return tools;
      const origin = yield* workspaceRelay(threadId).pipe(Effect.orElseSucceed(() => undefined));
      const available = yield* Effect.filter([...tools], (tool) =>
        Effect.gen(function* () {
          if (tool === "banneret_team")
            return yield* features.enabled("teamOffice", origin ?? undefined);
          if (
            origin &&
            tool.startsWith("banneret_lease_") &&
            (yield* feed.elsewhere(origin))?.tasks?.owner === "external" &&
            !(yield* features.enabled("plugins", origin))
          )
            return false;
          return yield* toolsFeatureEnabled(tool, origin ?? undefined).pipe(
            Effect.provideService(Features, features),
          );
        }),
      );
      return new Set(available);
    });

    const offerInputs = Effect.gen(function* () {
      const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
      const inputs: Array<unknown> = [yield* readDesignations.pipe(Effect.provideContext(context))];
      for (const workspace of workspaces) {
        if (workspace.kind !== "enterprise" || workspace.relay === undefined || workspace.deleted)
          continue;
        const view = yield* enrolment.status(workspace.relay.origin);
        // Only a joined relay's tools are read, as in forThread, so a machine that never joined asks none.
        const joined = view.state === "configured" && view.me !== undefined;
        inputs.push([
          workspace.relay.origin,
          workspace.projectKeys.toSorted(),
          view.state,
          view.me?.login ?? null,
          view.me?.permissions ?? null,
          joined ? yield* feed.mcpTools(view.relayOrigin) : null,
          // An owner change can leave `mcpTools` alone and still change the Hub's own tools.
          joined ? yield* feed.elsewhere(view.relayOrigin) : null,
        ]);
      }
      return inputsKey(inputs);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Banneret agent offer inputs failed", cause).pipe(Effect.as(undefined)),
      ),
    );

    const elsewhere = Effect.fn("BanneretAgentRelays.elsewhere")(
      function* (threadId: ThreadId) {
        const relay = yield* forThread(threadId);
        return relay === null ? null : yield* feed.elsewhere(relay.relayOrigin);
      },
      Effect.catchCause(() => Effect.succeed(null)),
    );

    return BanneretAgentRelays.of({
      forThread,
      workspaceRelay,
      workspaceScope,
      projectRelay,
      elsewhere,
      offered,
      offerInputs,
      forgetOffers: Cache.invalidateAll(offers),
    });
  }),
);

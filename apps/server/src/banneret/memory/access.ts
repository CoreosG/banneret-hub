import * as Schema from "effect/Schema";
import { isLinkedThread } from "../linkedThread.ts";
import { Features, featureEnabled, toolsFeatureEnabled } from "../Features.ts";
import { readPlugins } from "../plugins/registry.ts";
// oxlint-disable effecttsgo/node-builtin-import -- hashes a private store name.
import * as NodeCrypto from "node:crypto";
import {
  isPersonaChatThread,
  OrchestratorMcpFailure,
  type ThreadId,
  type EnvironmentId,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";

import { workspacesFilePath } from "../Workspaces.ts";
import { threadWorkspace } from "../plugins/workspace.ts";

import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { memoryEnabled, soloSkillsEnabled } from "./settings.ts";
import { gitCopyKeys, repoCommands } from "./repoSync.ts";
import { allowsPersonalRepo } from "./gitCopy.ts";
import { remoteIsPrivate } from "../sources/repoPrivacy.ts";
import { isMemoryFileError, makeMemoryScan, memoryScanUnavailable, scanMemory } from "./files.ts";
import { withNotes, type NoteScope } from "./store.ts";
import { relayCopyCommands } from "./relayCopyService.ts";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { isPersonaSession } from "../personas/narrowing.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

const storeName = (workspace: string | null, login: string | null) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([workspace, login]))
    .digest("hex");

/** The Personal store's file name: not a hash, so it can never be a workspace's store. */
export const personalStoreName = "personal.sqlite";

export const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Private memory is unavailable for this thread.",
  });
const featureOff = (message = "This feature is off in this workspace.") =>
  new OrchestratorMcpFailure({ code: "feature_unavailable", message });
/** Memory needs this computer's switch and the workspace's feature; each says which one is off. */
const machineMemoryOff = () =>
  featureOff('Memory is off on this computer. Turn on "Use Banneret memory" in Settings → Memory.');
const workspaceMemoryOff = () =>
  featureOff("Memory is off in this workspace. Turn it on in Settings → Banneret.");

const hasPluginCapability = (
  owner: { kind: string; id: string } | undefined,
  capability: "memory" | "skills" | "search" | "tasks" = "memory",
) =>
  !owner || owner.kind === "solo"
    ? readPlugins(owner?.id ?? { kind: "default" }).pipe(
        Effect.map((plugins) => plugins.some((p) => p.manifest.capabilities.includes(capability))),
      )
    : Effect.succeed(false);

/**
 * The secret check for text from a workspace: its relay's scanner, or the built-in one without a
 * relay. A relay that cannot give its scanner refuses every value.
 */
export const secretScanOf = (
  enrolment: typeof BanneretEnrolment.Service,
  origin: string | undefined,
) =>
  origin
    ? Effect.flatMap(
        enrolment.relay(origin),
        (relay) =>
          relay?.secretScanner.pipe(
            Effect.map(makeMemoryScan),
            Effect.orElseSucceed(() => memoryScanUnavailable),
          ) ?? Effect.succeed(memoryScanUnavailable),
      )
    : Effect.succeed(scanMemory);

/** What a thread's relay says Banneret does not own; null for a Solo thread or a relay without owners. */
const relayElsewhere = Effect.fn("Banneret.relayElsewhere")(function* (
  owner: { relay?: { origin: string } | undefined } | undefined,
) {
  return owner?.relay ? yield* (yield* BanneretRelayFeed).elsewhere(owner.relay.origin) : null;
});

const ownerOfThread = Effect.fn("Banneret.ownerOfThread")(
  function* (threadId: ThreadId, environment: EnvironmentId) {
    const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
    return thread
      ? (yield* threadWorkspace(threadId, thread.projectId, environment))?.owner
      : undefined;
  },
  Effect.catchCause(() => Effect.undefined),
);

export const workspaceServesMemory = Effect.fn("Banneret.workspaceServesMemory")(function* (
  owner: BanneretWorkspace | undefined,
) {
  if (!(yield* memoryEnabled)) return false;
  if (!(yield* featureEnabled("memory", owner?.relay?.origin, owner?.id))) return false;
  return owner?.kind === "enterprise"
    ? !(yield* relayElsewhere(owner))?.memory
    : !(yield* hasPluginCapability(owner, "memory"));
});

/**
 * Whether the Hub offers its own memory, skills or search to a thread's agent. In an Enterprise
 * workspace the relay's owners decide. In a Solo one, a plugin that provides the capability takes it,
 * and the machine's skills switch turns the Hub's skills off. The person's own pages do not ask this.
 */
export const hubServes = Effect.fn("Banneret.serves")(function* (
  threadId: ThreadId,
  environment: EnvironmentId,
  capability: "memory" | "skills" | "search",
) {
  // A persona chat has the persona's memory only, so the Hub's never reaches it or learns from it.
  if (capability === "memory" && (isPersonaSession(threadId) || !(yield* memoryEnabled)))
    return false;
  const owner = yield* ownerOfThread(threadId, environment);
  if (capability === "memory") return yield* workspaceServesMemory(owner);
  if (
    !(yield* featureEnabled(
      capability === "search" ? "knowledgeSearch" : capability,
      owner?.relay?.origin,
      owner?.id,
    ))
  )
    return false;
  if (owner?.kind === "enterprise") return !(yield* relayElsewhere(owner))?.[capability];
  if (yield* hasPluginCapability(owner, capability)) return false;
  return capability !== "skills" || (yield* soloSkillsEnabled);
});

export type SkillNeed = "tasks" | "memory" | "asks" | "reviews";

/**
 * What a thread's workspace offers that a default skill may need, whether Banneret or another owner
 * provides it. A Solo workspace has tasks only through a plugin.
 */
export const offeredToSkills = Effect.fn("Banneret.offeredToSkills")(function* (
  threadId: ThreadId,
  environment: EnvironmentId,
  chatFlags: readonly string[] = [],
) {
  const owner = yield* ownerOfThread(threadId, environment);
  const elsewhere = yield* relayElsewhere(owner);
  const offered = new Set<SkillNeed>();
  const origin = owner?.relay?.origin;
  if (
    origin &&
    !elsewhere?.chat &&
    chatFlags.includes("agent_asks") &&
    (yield* featureEnabled("teamChat", origin)) &&
    (yield* featureEnabled("asks", origin))
  ) {
    offered.add("asks");
    if (
      chatFlags.includes("reviews") &&
      (yield* featureEnabled("reviewRequests", origin)) &&
      (yield* featureEnabled("providerIntegrations", origin))
    )
      offered.add("reviews");
  }
  if (
    (yield* toolsFeatureEnabled("banneret_lease_take", owner?.relay?.origin, owner?.id)) &&
    (owner?.kind === "enterprise"
      ? elsewhere?.tasks?.owner !== "off"
      : yield* hasPluginCapability(owner, "tasks"))
  )
    offered.add("tasks");
  if (
    elsewhere?.memory
      ? elsewhere.memory.owner === "external"
      : (yield* hasPluginCapability(owner, "memory")) || (yield* workspaceServesMemory(owner))
  )
    offered.add("memory");
  return offered;
});

/** A skill proposal is stored as a note, so it needs Banneret's memory as well as its skills. */
export const offersSkillProposals = Effect.fn("Banneret.skillProposals")(function* (
  threadId: ThreadId,
  environment: EnvironmentId,
) {
  return (
    (yield* hubServes(threadId, environment, "skills")) &&
    (yield* hubServes(threadId, environment, "memory"))
  );
});
export const memoryAccess = Effect.fn("BanneretMemory.access")(
  function* (
    threadId: ThreadId,
    environment: EnvironmentId,
    capability: "memory" | "skills" | "search" = "memory",
  ) {
    if (capability === "memory" && !(yield* memoryEnabled)) return yield* machineMemoryOff();
    const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
    if (isLinkedThread(thread) || thread.guestShare || thread.deletedAt || thread.archivedAt)
      return yield* unavailable();
    // Nor do a persona chat's delegated or forked threads, which carry its conversation.
    if (
      capability === "memory" &&
      (isPersonaChatThread(threadId) || isPersonaChatThread(thread.lineage.rootThreadId))
    )
      return yield* unavailable();
    const workspace = yield* threadWorkspace(threadId, thread.projectId, environment);
    if (!workspace) return yield* unavailable();
    const { owner, orchestrator } = workspace;
    const features = yield* Features;
    const origin = owner?.relay?.origin;
    const featureAvailable = features.enabled(
      capability === "search" ? "knowledgeSearch" : capability,
      origin,
      owner?.id,
    );
    if (!(yield* featureAvailable))
      return yield* capability === "memory" ? workspaceMemoryOff() : featureOff();
    const settingContext = yield* Effect.context<Effect.Services<typeof memoryEnabled>>();
    /** Why `available` said no, read again: either switch may have changed since. */
    const whyOff = Effect.gen(function* () {
      if (capability !== "memory") return featureOff();
      const on = yield* memoryEnabled.pipe(Effect.provideContext(settingContext));
      return on ? workspaceMemoryOff() : machineMemoryOff();
    });
    const available =
      capability === "memory"
        ? memoryEnabled.pipe(
            Effect.provideContext(settingContext),
            Effect.flatMap((on) => (on ? featureAvailable : Effect.succeed(false))),
          )
        : featureAvailable;
    if (yield* hasPluginCapability(owner, capability)) return yield* unavailable();
    let login: string | null = null;
    if (owner?.relay) {
      const status = yield* (yield* BanneretEnrolment).status(owner.relay.origin);
      if (status.state === "configured") login = status.me?.login ?? null;
    }
    if (capability === "skills" && owner?.kind === "enterprise" && !login)
      return yield* unavailable();
    const path = yield* Path.Path;
    const dir = path.join(path.dirname(yield* workspacesFilePath), "memory");
    const hash = storeName(owner?.id ?? null, login);
    const fs = yield* FileSystem.FileSystem;
    const file = path.join(dir, hash + ".sqlite");
    const enrolment = yield* BanneretEnrolment;
    const clock = yield* Clock.Clock;
    const secretScan = secretScanOf(enrolment, origin);
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const secrets = yield* Effect.serviceOption(ServerSecretStore);
    const askSources = Effect.runPromiseWith(
      yield* Effect.context<Effect.Services<ReturnType<typeof remoteIsPrivate>>>(),
    );
    const repo = repoCommands({
      file,
      keys: gitCopyKeys(secrets, file, run),
      personalFile: path.join(dir, personalStoreName),
      now: () => clock.currentTimeMillisUnsafe(),
      scan: () => run(secretScan),
      delay: (signal) => run(Effect.sleep("1200 millis"), { signal }),
      project: thread.projectId,
      workspace: hash,
      projectFolder: storeName(workspace.projectKey ?? thread.projectId, null),
      enterprise: owner?.kind === "enterprise",
      privacyCheck: origin ? (url: string) => askSources(remoteIsPrivate(origin, url)) : undefined,
      enabled: () => run(available),
      allowed: async () => {
        if (!(await run(available))) return false;
        if (owner?.kind !== "enterprise") return true;
        if (!origin || !login) return false;
        return run(
          Effect.gen(function* () {
            const relay = yield* enrolment.relay(origin);
            if (!relay) return false;
            const status = yield* relay.status;
            if (status.state !== "configured" || status.me?.login !== login) return false;
            const reply = yield* relay.signedGet("/relay/v1/capabilities");
            return reply.status === 200 && allowsPersonalRepo(reply.body);
          }).pipe(Effect.orElseSucceed(() => false)),
        );
      },
    });
    const relayCopy = relayCopyCommands({
      file,
      project: thread.projectId,
      now: () => clock.currentTimeMillisUnsafe(),
      scan: () => run(secretScan),
      origin: login ? origin : undefined,
      run,
      relay: enrolment.relay,
      secrets,
      delay: (signal) => run(Effect.sleep("1200 millis"), { signal }),
      enabled: () => run(available),
    });
    const scheduleCopies = () => {
      repo.schedule();
      relayCopy.schedule();
    };
    const open = Effect.fn("BanneretMemory.open")(
      function* <T>(run: Parameters<typeof withNotes<T>>[3], mode?: "watcher", scope?: NoteScope) {
        if (!(yield* available)) return yield* yield* whyOff;
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
        // A locked store is looked at again on the next open.
        if (capability === "memory")
          yield* Effect.ignore(Effect.try({ try: () => repo.resume(), catch: unavailable }));
        const now = yield* Clock.currentTimeMillis;
        const scan = yield* secretScan;
        return yield* Effect.try({
          try: () =>
            withNotes(
              file,
              thread.projectId,
              now,
              run,
              mode === "watcher" || capability !== "memory" ? undefined : scheduleCopies,
              mode !== "watcher",
              scan,
              scope,
            ),
          catch: (error) =>
            isMcpFailure(error)
              ? error
              : new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: isMemoryFileError(error)
                    ? error.message
                    : "Could not complete memory operation. Check the note key and workspace.",
                }),
        });
      },
      Effect.mapError((e) => (e._tag === "OrchestratorMcpFailure" ? e : unavailable())),
    );
    // The Personal box is one store per machine, outside every workspace's file and never keyed by a
    // relay login. It is opened with no copy hooks, so no relay or company copy can reach it.
    const openPersonal = Effect.fn("BanneretMemory.openPersonal")(
      function* <T>(run: Parameters<typeof withNotes<T>>[3], mode?: "watcher", agent = true) {
        if (!(yield* available)) return yield* yield* whyOff;
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
        const now = yield* Clock.currentTimeMillis;
        const scan = yield* secretScan;
        return yield* Effect.try({
          try: () =>
            withNotes(
              path.join(dir, personalStoreName),
              "",
              now,
              run,
              // A change to a Personal note schedules only the person's own Git copy, never a relay copy.
              mode === "watcher" ? undefined : repo.schedule,
              mode !== "watcher",
              scan,
              agent ? {} : undefined,
              true,
            ),
          catch: (error) =>
            isMcpFailure(error)
              ? error
              : new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: isMemoryFileError(error)
                    ? error.message
                    : "Could not complete memory operation. Check the note key.",
                }),
        });
      },
      Effect.mapError((e) => (e._tag === "OrchestratorMcpFailure" ? e : unavailable())),
    );
    return {
      open,
      openPersonal,
      secretScan,
      storeId: hash,
      providerInstanceId: thread.providerInstanceId,
      root: thread.worktreePath ?? workspace.root,
      title: thread.title,
      origin: login ? origin : undefined,
      orchestrator,
      main: workspace.main,
      repo,
      relayCopy,
      enterprise: owner?.kind === "enterprise",
    };
  },
  Effect.mapError((error) => (isMcpFailure(error) ? error : unavailable())),
);

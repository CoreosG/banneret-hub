// oxlint-disable effecttsgo/node-builtin-import -- hashes a reviewed import.
import * as NodeCrypto from "node:crypto";
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  PROVIDER_DISPLAY_NAMES,
  TaskLeaseError,
  type BanneretWorkspace,
  type MemoryMode,
  type MemoryProviderImport,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { isLinkedThread } from "../linkedThread.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { readForMemory } from "../Workspaces.ts";
import { memoryAccess, workspaceServesMemory } from "./access.ts";
import { readCaptureSettings } from "./captureSettings.ts";
import { safeMemoryPayload } from "./files.ts";
import { hasMemoryModelFor } from "./memoryModels.ts";
import { installMemoryMode, memoryLaunchSwitch, observedMemoryMode } from "./modeLaunch.ts";
import { readMemoryMode, writeMemoryMode } from "./modeStore.ts";

const error = (detail: string) => new TaskLeaseError({ reason: "unavailable", detail });
const asRpcError = Effect.mapError((cause: { message: string }) => error(cause.message));

const workspace = Effect.fn("MemoryMode.workspace")(function* (id: string | null) {
  if (id === null) return undefined;
  const owner = (yield* readForMemory).find(
    (candidate) => candidate.id === id && !candidate.deleted,
  );
  if (!owner) return yield* error("This workspace is unavailable on this machine.");
  return owner;
});

const threadScope = Effect.fn("MemoryMode.threadScope")(function* (threadId: ThreadId) {
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId);
  if (!shell || isLinkedThread(shell) || shell.deletedAt || shell.archivedAt) return null;
  const { thread } = yield* threads.getThreadRecords(threadId, []);
  if (thread.guestShare) return null;
  const scope = yield* threadWorkspace(threadId, thread.projectId, environment);
  return scope ? { thread, environment, owner: scope.owner } : null;
});

const unknownSwitch = (driver: ProviderDriverKind) =>
  `Banneret-only is not available for ${PROVIDER_DISPLAY_NAMES[driver] ?? driver}.`;

const runnable = (provider: ServerProvider) =>
  provider.enabled && provider.installed && provider.auth.status !== "unauthenticated";

const unavailableReason = Effect.fn("MemoryMode.unavailableReason")(function* (
  owner: BanneretWorkspace | undefined,
  instanceId?: ProviderInstanceId,
  driver?: ProviderDriverKind,
) {
  if (driver && !memoryLaunchSwitch(driver)) return unknownSwitch(driver);
  if (!(yield* workspaceServesMemory(owner)))
    return "Built-in memory is off or unavailable in this workspace.";
  const settings = yield* Effect.option(readCaptureSettings);
  if (Option.isNone(settings)) return "Automatic memory capture settings could not be read.";
  const capture = settings.value;
  if (!capture.enabled) return "Automatic memory capture is off on this machine.";
  const providers = yield* (yield* ProviderRegistry).getProviders;
  const supported = providers.filter(
    (provider) =>
      runnable(provider) &&
      memoryLaunchSwitch(provider.driver) &&
      (instanceId === undefined || provider.instanceId === instanceId),
  );
  if (!supported.length) return "No supported provider is available for this session.";
  const modelAvailable = yield* hasMemoryModelFor(
    supported.map(({ instanceId, driver }) => ({
      instanceId,
      driver,
      model: DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver],
    })),
  );
  return modelAvailable ? null : "Automatic memory capture has no available model.";
});

const view = Effect.fn("MemoryMode.view")(function* (
  owner: BanneretWorkspace | undefined,
  instance?: ProviderInstanceId,
  driver?: ProviderDriverKind,
) {
  const { mode, updatedAt } = yield* readMemoryMode(owner?.id ?? null);
  const unavailable = yield* unavailableReason(owner, instance, driver);
  return { mode, updatedAt: updatedAt || null, unavailable };
});

export const setupMemoryMode = Effect.gen(function* () {
  const choose = Effect.fn("MemoryMode.choose")(
    function* (target: Parameters<Parameters<typeof installMemoryMode>[0]>[0]) {
      const scope = yield* threadScope(target.threadId);
      if (!scope) return "layered" as const;
      const { mode } = yield* readMemoryMode(scope.owner?.id ?? null);
      if (mode === "layered") return mode;
      const unavailable = yield* unavailableReason(scope.owner, target.instanceId);
      if (unavailable) return { unavailable };
      const access = yield* memoryAccess(target.threadId, scope.environment);
      const scan = yield* access.secretScan;
      return safeMemoryPayload("", scan)
        ? mode
        : { unavailable: "The workspace's memory secret scanner is unavailable." };
    },
    Effect.catchCause(() =>
      Effect.succeed({ unavailable: "Could not check built-in memory for this session." }),
    ),
  );
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof choose>>>();
  yield* installMemoryMode((target) => choose(target).pipe(Effect.provideContext(context)));
});

const importTarget = Effect.fn("MemoryMode.importTarget")(function* (workspaceId: string | null) {
  const owner = yield* workspace(workspaceId);
  if (!(yield* workspaceServesMemory(owner)))
    return yield* error("Built-in memory is unavailable in this workspace.");
  const role = (yield* readDesignations)[workspaceId ?? PERSONAL_KEY];
  const targets = role ? [role.main, ...Object.values(role.projects)] : [];
  for (const threadId of targets) {
    if (!threadId) continue;
    const scope = yield* threadScope(threadId);
    if (!scope || (scope.owner?.id ?? null) !== workspaceId) continue;
    const access = yield* memoryAccess(threadId, scope.environment);
    if (access.orchestrator) return { access, threadId, projectId: scope.thread.projectId };
  }
  return yield* error("Designate an orchestrator in this workspace to import provider notes.");
});

export const memoryModeHandlers = {
  "memory.importProvider": Effect.fn("MemoryMode.importProvider")(function* ({
    workspaceId,
    provider,
    files,
    batch,
    review,
  }: MemoryProviderImport) {
    const { access, threadId, projectId } = yield* importTarget(workspaceId);
    // A scanner that refuses nothing-at-all is down: say so, not that every file holds private text.
    if (!safeMemoryPayload("", yield* access.secretScan))
      return yield* error("Could not check the files for secrets. Try again.");
    const project = Option.getOrUndefined(yield* (yield* ProjectService).getShell(projectId));
    const destination = {
      orchestrator: access.title,
      main: access.main,
      project: project?.title ?? null,
    };
    // One transaction: the plan that is compared is the plan that is written, all of it or none.
    return yield* access.open(
      (store) => {
        const { notes, ...counts } = store.planImport(files, provider, batch);
        const current = NodeCrypto.createHash("sha256")
          .update(
            JSON.stringify([
              access.storeId,
              threadId,
              projectId,
              destination,
              provider,
              notes,
              counts,
            ]),
          )
          .digest("hex");
        const changed = review !== null && review !== current;
        const stage = review !== null && !changed;
        if (stage) store.stageImport(notes, batch);
        return {
          review: current,
          destination,
          proposals:
            review === null
              ? notes.map(({ file, note }) => ({
                  provider,
                  file,
                  key: note.key,
                  text: note.text,
                  scope: note.scope === "workspace" ? ("workspace" as const) : ("project" as const),
                }))
              : [],
          ...counts,
          staged: stage ? notes.length : 0,
          changed,
        };
      },
      review === null ? "watcher" : undefined,
    );
  }, asRpcError),
  "memory.getMode": Effect.fn("MemoryMode.getWorkspace")(function* ({
    workspaceId,
  }: {
    workspaceId: string | null;
  }) {
    return yield* view(yield* workspace(workspaceId));
  }, asRpcError),
  "memory.setMode": Effect.fn("MemoryMode.setWorkspace")(function* ({
    workspaceId,
    mode,
  }: {
    workspaceId: string | null;
    mode: MemoryMode;
  }) {
    const owner = yield* workspace(workspaceId);
    const unavailable = yield* unavailableReason(owner);
    if (mode === "banneret_only" && unavailable) return yield* error(unavailable);
    const saved = yield* writeMemoryMode(workspaceId, mode);
    return { ...saved, updatedAt: saved.updatedAt || null, unavailable };
  }, asRpcError),
  "memory.sessionMode": Effect.fn("MemoryMode.session")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    const scope = yield* threadScope(threadId);
    if (!scope) return null;
    const { providerThreads } = yield* (yield* ThreadManagementService).getThreadRecords(threadId, [
      "providerThreads",
    ]);
    const instance = scope.thread.providerInstanceId;
    const live = providerThreads.filter(
      (entry) =>
        entry.providerInstanceId === instance &&
        (entry.status === "idle" || entry.status === "active"),
    );
    const provider =
      live.find(({ id }) => id === scope.thread.activeProviderThreadId) ?? live.at(-1);
    const snapshot = (yield* (yield* ProviderRegistry).getProviders).find(
      (candidate) => candidate.instanceId === instance,
    );
    const driver = provider?.driver ?? snapshot?.driver ?? null;
    const current = yield* view(scope.owner, instance ?? undefined, driver ?? undefined);
    const receipt = instance ? observedMemoryMode(threadId, instance) : undefined;
    const matched =
      receipt && provider?.providerSessionId === receipt.sessionId ? receipt : undefined;
    const session =
      matched?.mode ??
      (driver && !memoryLaunchSwitch(driver) && current.mode === "banneret_only"
        ? "unavailable"
        : driver && memoryLaunchSwitch(driver) && provider?.providerSessionId
          ? "unconfirmed"
          : null);
    return { ...current, driver, session, sessionReason: matched?.reason ?? null };
  }, asRpcError),
};

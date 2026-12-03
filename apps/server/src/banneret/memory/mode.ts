import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  PROVIDER_DISPLAY_NAMES,
  TaskLeaseError,
  textGeneratorForSelection,
  type BanneretWorkspace,
  type MemoryMode,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { readForMemory } from "../Workspaces.ts";
import { memoryAccess, workspaceServesMemory } from "./access.ts";
import { readCaptureSettings } from "./captureSettings.ts";
import { safeMemoryPayload } from "./files.ts";
import { installMemoryMode, memoryLaunchSwitch, observedMemoryMode } from "./modeLaunch.ts";
import { readMemoryMode, writeMemoryMode } from "./modeStore.ts";
import { memoryEnabled } from "./settings.ts";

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
  if (!shell || shell.linkOrigin || shell.deletedAt || shell.archivedAt) return null;
  const { thread } = yield* threads.getThreadRecords(threadId, []);
  if (thread.guestShare) return null;
  const scope = yield* threadWorkspace(threadId, thread.projectId, environment);
  return scope ? { thread, environment, owner: scope.owner } : null;
});

const unknownSwitch = (driver: ProviderDriverKind) =>
  `Banneret-only is not available for ${PROVIDER_DISPLAY_NAMES[driver] ?? driver}.`;

const runnable = (provider: ServerProvider) =>
  provider.enabled && provider.installed && provider.auth.status !== "unauthenticated";

const mayCapture = (provider: ServerProvider) =>
  runnable(provider) && provider.supportsTextGeneration !== false;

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
  const selection = capture.modelSelection;
  if (selection) {
    const serverSettings = yield* (yield* ServerSettingsService).getSettings;
    const generator = textGeneratorForSelection(serverSettings, selection.instanceId);
    if (
      generator
        ? generator.enabled
        : providers.some(
            (provider) => provider.instanceId === selection.instanceId && mayCapture(provider),
          )
    )
      return null;
  } else if (
    supported.some(
      (provider) =>
        mayCapture(provider) && DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver],
    )
  ) {
    return null;
  }
  return "Automatic memory capture has no available model.";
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
      if (!(yield* memoryEnabled)) return "layered" as const;
      const scope = yield* threadScope(target.threadId);
      if (!scope) return "layered" as const;
      const { mode } = yield* readMemoryMode(scope.owner?.id ?? null);
      if (mode === "layered") return mode;
      if (yield* unavailableReason(scope.owner, target.instanceId)) return "unavailable" as const;
      const access = yield* memoryAccess(target.threadId, scope.environment);
      const scan = yield* access.secretScan;
      return safeMemoryPayload("", scan) ? mode : ("unavailable" as const);
    },
    Effect.catchCause(() => Effect.succeed("unavailable" as const)),
  );
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof choose>>>();
  yield* installMemoryMode((target) => choose(target).pipe(Effect.provideContext(context)));
});

export const memoryModeHandlers = {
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
    const provider =
      providerThreads.find(({ id }) => id === scope.thread.activeProviderThreadId) ??
      providerThreads.findLast(
        (entry) =>
          entry.providerInstanceId === scope.thread.providerInstanceId && entry.status !== "closed",
      );
    const instance = scope.thread.providerInstanceId;
    const snapshot = (yield* (yield* ProviderRegistry).getProviders).find(
      (candidate) => candidate.instanceId === instance,
    );
    const driver = provider?.driver ?? snapshot?.driver ?? null;
    const current = yield* view(scope.owner, instance ?? undefined, driver ?? undefined);
    const receipt = instance ? observedMemoryMode(threadId, instance) : undefined;
    const session =
      receipt && provider?.providerSessionId === receipt.sessionId
        ? receipt.mode
        : driver && !memoryLaunchSwitch(driver) && current.mode === "banneret_only"
          ? ("unavailable" as const)
          : null;
    return { ...current, driver, session };
  }, asRpcError),
};

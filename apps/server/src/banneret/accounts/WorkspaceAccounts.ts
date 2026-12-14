import {
  ProviderInstanceId,
  ProjectId,
  TaskLeaseError,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type WorkspaceAccountInput,
  type WorkspaceAccountView,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { accountJoin, relayHash } from "../relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";
import { readScratchWorkspaceId } from "../ScratchOwnership.ts";
import { readForMemory } from "../Workspaces.ts";
import { WorkspaceAccounts, type Request, type Result, type StopCheck } from "./Gate.ts";
import {
  Binding,
  ClaudeProfile,
  chooseAccount,
  resolveWorkspaceProvider,
  sameScope,
  sharesLogin,
  remedies,
  type AccountScope,
  type Hold,
} from "./selection.ts";

const State = Schema.fromJsonString(
  Schema.Struct({
    bindings: Schema.Array(Binding),
    history: Schema.Record(Schema.String, Binding),
  }),
);
type State = typeof State.Type;
const encode = Schema.encodeEffect(State);
const decode = Schema.decodeUnknownEffect(State);
const isClaude = (provider: ServerProvider) => provider.driver === "claudeAgent";
const failed = (detail: string) => new TaskLeaseError({ reason: "unavailable", detail });
const isLeaseError = Schema.is(TaskLeaseError);
const unavailable = () => failed(remedies.account_unavailable);
const hold = (reason: Hold): Result => ({ hold: reason });

function verifiedProfile(provider: ServerProvider, now: number): ClaudeProfile | null {
  const { auth, continuation } = provider;
  const login = auth.email?.trim().toLowerCase();
  const home = continuation?.groupKey;
  const age = now - Date.parse(provider.checkedAt);
  if (
    !isClaude(provider) ||
    !provider.enabled ||
    !provider.installed ||
    provider.status !== "ready" ||
    !isProviderAvailable(provider) ||
    provider.modelsRetained ||
    !Number.isFinite(age) ||
    age > 15 * 60_000 ||
    age < -60_000 ||
    auth.status !== "authenticated" ||
    !login ||
    !home?.startsWith("claude:home:") ||
    !auth.type ||
    auth.endpoint ||
    ["apiKey", "bedrock", "customEndpoint"].includes(auth.type)
  )
    return null;
  return {
    id: provider.instanceId,
    home,
    login,
    auth: auth.type,
    ...(auth.workspaceId && { organization: auth.workspaceId }),
    ...(auth.profileId && { profile: auth.profileId }),
  };
}

export const make = Effect.fn("WorkspaceAccounts.make")(function* ({
  registry,
  projects,
  enrichment,
  settings,
}: {
  registry: Pick<ProviderRegistry["Service"], "getProviders" | "streamChanges">;
  projects: Pick<ProjectService["Service"], "getShell">;
  enrichment: Pick<ProjectEnrichmentService["Service"], "peek">;
  settings: Pick<ServerSettingsService["Service"], "getSettings">;
}) {
  const config = yield* ServerConfig;
  const env = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const secrets = yield* ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context =
    yield* Effect.context<
      Effect.Services<
        | typeof readForMemory
        | ReturnType<typeof readScratchWorkspaceId>
        | ReturnType<typeof accountJoin>
      >
    >();
  const workspaces = readForMemory.pipe(Effect.provideContext(context));
  const lock = yield* Semaphore.make(1);
  let stops: StopCheck | undefined;
  const storeKey = "workspace-claude-" + relayHash(env);
  const read = Effect.gen(function* () {
    const stored = yield* secrets.get(storeKey);
    if (Option.isNone(stored)) return { bindings: [], history: {} } as State;
    return yield* decode(new TextDecoder().decode(stored.value));
  });
  const save = Effect.fn("ClaudeAccount.save")(function* (data: State) {
    yield* secrets.set(storeKey, new TextEncoder().encode(yield* encode(data)));
  });
  const scopeOf = Effect.fn("ClaudeAccount.scope")(function* (
    owner: BanneretWorkspace | undefined | null,
  ): Effect.fn.Return<AccountScope | null> {
    if (owner === null || owner?.deleted) return null;
    if (!owner) return { workspace: null };
    if (owner.kind === "solo") return { workspace: owner.id };
    if (!owner.relay) return null;
    const join = yield* accountJoin(config.stateDir, owner.relay.origin).pipe(
      Effect.provideContext(context),
    );
    return join && { workspace: owner.id, ...join };
  });
  const target = Effect.fn("ClaudeAccount.target")(function* (id: string | null) {
    return yield* scopeOf(
      id === null ? undefined : ((yield* workspaces).find((w) => w.id === id) ?? null),
    );
  });
  const scratch = path.resolve(config.baseDir, "scratch");
  const realScratch = yield* fs.realPath(scratch).pipe(Effect.orElseSucceed(() => scratch));
  const locate = Effect.fn("ClaudeAccount.locate")(
    function* (request: Request) {
      if (!request.projectId) return null;
      const shell = yield* projects.getShell(ProjectId.make(request.projectId));
      if (Option.isNone(shell)) return null;
      const project = shell.value;
      const root = path.resolve(project.workspaceRoot);
      if (project.legacyScratch || root === scratch || root === realScratch) {
        if (typeof request.launchWorkspace === "string")
          return yield* target(
            request.launchWorkspace === "personal" ? null : request.launchWorkspace,
          );
        if (!request.threadId) return null;
        const recorded = yield* readScratchWorkspaceId(request.threadId).pipe(
          Effect.provideContext(context),
        );
        return yield* target(recorded ?? null);
      }
      const owners = ownersByKey(yield* workspaces);
      const peek = yield* enrichment.peek(root);
      if (!peek.repositoryIdentityResolved && owners.keys().some((key) => key.startsWith("repo:")))
        return null;
      return yield* scopeOf(
        ownerOf(owners, { ...project, repositoryIdentity: peek.repositoryIdentity }, env),
      );
    },
    Effect.orElseSucceed(() => null),
  );

  const manage = Effect.fn("ClaudeAccount.manage")(
    function* (input: WorkspaceAccountInput) {
      const scope = yield* target(typeof input.workspaceId === "string" ? input.workspaceId : null);
      if (!scope) return yield* failed(remedies.workspace_unknown);
      const state = yield* read;
      const providers = (yield* registry.getProviders).filter(isClaude);
      const now = yield* Clock.currentTimeMillis;
      const catalog = providers.map((provider) => verifiedProfile(provider, now));
      const confirm = (profile: ClaudeProfile) => relayHash(JSON.stringify([env, scope, profile]));
      let bindings = state.bindings;
      const change = input.change;
      if (change) {
        const profile =
          change.kind === "choose" ? catalog.find((p) => p?.id === change.instanceId) : null;
        if (change.kind === "choose" && (!profile || confirm(profile) !== change.confirmation))
          return yield* failed(remedies.account_changed);
        const result = chooseAccount(
          bindings,
          scope,
          profile ?? null,
          change.kind === "choose" && change.share,
        );
        if ("hold" in result)
          return yield* failed("Confirm sharing this Claude login with another workspace.");
        bindings = [
          ...bindings.filter((entry) => entry.scope.workspace !== scope.workspace),
          result,
        ];
        yield* save({ ...state, bindings });
      }
      const selected = bindings.find((b) => sameScope(b.scope, scope))?.profile?.id ?? null;
      const decision = resolveWorkspaceProvider(
        { scope, catalog, bindings },
        { id: selected ?? catalog[0]?.id ?? "", implicit: true },
      );
      return {
        selected,
        ...("hold" in decision && { reason: remedies[decision.hold] }),
        choices: providers.map((provider, i) => {
          const profile = catalog[i];
          return {
            instanceId: provider.instanceId,
            label: provider.displayName ?? provider.instanceId,
            ...(profile && { login: profile.login, confirmation: confirm(profile) }),
            shared: !!profile && "hold" in chooseAccount(bindings, scope, profile, false),
          };
        }),
      } satisfies WorkspaceAccountView;
    },
    Effect.mapError((error) => (isLeaseError(error) ? error : unavailable())),
    lock.withPermits(1),
  );

  const resolve = Effect.fn("ClaudeAccount.resolve")(
    function* (request: Request) {
      const all = yield* registry.getProviders;
      const requested = all.find((provider) => provider.instanceId === request.instanceId);
      if (!request.requiredWorkspace && requested && !isClaude(requested))
        return { id: request.instanceId };
      if (!request.requiredWorkspace && !requested && request.instanceId !== "claudeAgent") {
        const current = yield* settings.getSettings;
        if (
          current.providerInstances[ProviderInstanceId.make(request.instanceId)]?.driver !==
          "claudeAgent"
        ) {
          const state = yield* read;
          if (
            state.bindings.some((b) => b.profile?.id === request.instanceId) ||
            (request.threadId &&
              state.history[relayHash(request.threadId)]?.profile?.id === request.instanceId)
          )
            return hold("account_unavailable");
          return { id: request.instanceId };
        }
      }
      const scope = yield* locate(request);
      if (
        !scope ||
        (request.transferred && request.requiredWorkspace !== (scope.workspace ?? "personal"))
      )
        return hold("workspace_unknown");
      const workspace = scope.workspace ?? "personal";
      const held = (reason: Hold): Result => ({ hold: reason, workspace });
      const now = yield* Clock.currentTimeMillis;
      const providers = all.filter(isClaude);
      const catalog = providers.map((p) => verifiedProfile(p, now));
      const historyKey = request.threadId && relayHash(request.threadId);
      const state = yield* read;
      const source = request.sourceThreadId
        ? state.history[relayHash(request.sourceThreadId)]
        : undefined;
      const previous = (historyKey ? state.history[historyKey] : undefined) ?? source;
      if (previous && (!previous.profile || !sameScope(scope, previous.scope)))
        return held("selection_conflict");
      const decision = resolveWorkspaceProvider(
        { scope, catalog, bindings: state.bindings },
        {
          id: request.instanceId,
          implicit: !!request.implicit,
          transferred: !!request.transferred,
          ...(previous?.profile && { history: previous.profile }),
        },
      );
      if ("hold" in decision) return held(decision.hold);
      const index = providers.findIndex((p) => p.instanceId === decision.id);
      const provider = providers[index],
        profile = catalog[index];
      if (
        !provider ||
        !profile ||
        !resolveProjectProviderInstanceEnabled(
          yield* settings.getSettings,
          ProjectId.make(request.projectId!),
          provider.instanceId,
        )
      )
        return held("account_unavailable");
      if (
        request.previousId &&
        request.previousId !== decision.id &&
        providers.some((p) => p.instanceId === request.previousId)
      )
        return held("selection_conflict");
      if (request.model) {
        if (
          !provider.models.some(
            (m) => m.slug === request.model || m.aliases?.includes(request.model!),
          )
        )
          return held("account_unavailable");
        if (
          providers.some((other, index) => {
            const alias = catalog[index];
            return (
              !!alias &&
              sharesLogin(profile, alias) &&
              !!exhaustedUsageWindow(other, now, request.model)
            );
          }) ||
          (stops && (yield* stops(request.projectId!, decision.id, request.model, workspace)))
        )
          return held("usage_held");
      }
      if (request.remember && historyKey && !state.history[historyKey])
        yield* save({ ...state, history: { ...state.history, [historyKey]: { scope, profile } } });
      return { id: decision.id, workspace };
    },
    Effect.orElseSucceed(() => hold("account_unavailable")),
    lock.withPermits(1),
  );

  const eligible = Effect.fn("ClaudeAccount.eligible")(
    function* (workspace: string | null, origin?: string) {
      const scope = yield* target(workspace);
      if (!scope || scope.origin !== origin) return undefined;
      const state = yield* read;
      const now = yield* Clock.currentTimeMillis;
      const catalog = (yield* registry.getProviders)
        .filter(isClaude)
        .map((p) => verifiedProfile(p, now));
      const result = resolveWorkspaceProvider(
        { scope, catalog, bindings: state.bindings },
        { id: catalog[0]?.id ?? "", implicit: true },
      );
      return "hold" in result ? undefined : result.id;
    },
    Effect.orElseSucceed(() => undefined),
  );

  const forget = Effect.fn("ClaudeAccount.forget")(
    function* (origin: string) {
      const state = yield* read;
      const bindings = state.bindings.filter((b) => b.scope.origin !== origin);
      if (bindings.length === state.bindings.length) return;
      yield* save({
        bindings,
        history: Object.fromEntries(
          Object.entries(state.history).map(([k, v]) => [
            k,
            v.scope.origin === origin ? { scope: { workspace: null }, profile: null } : v,
          ]),
        ),
      });
    },
    lock.withPermits(1),
    Effect.catch(() =>
      Effect.logWarning(
        "Could not remove the previous Claude binding. Its enrolment no longer matches.",
      ),
    ),
  );

  yield* Effect.forkScoped(
    Stream.runForEach(registry.streamChanges, (snapshot) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const state = yield* read;
          const config = yield* settings.getSettings;
          const bindings = state.bindings.map((b) =>
            b.profile &&
            !snapshot.some((p) => isClaude(p) && p.instanceId === b.profile?.id) &&
            config.providerInstances[ProviderInstanceId.make(b.profile.id)]?.driver !==
              "claudeAgent"
              ? { ...b, profile: null }
              : b,
          );
          if (bindings.some((b, i) => b !== state.bindings[i])) yield* save({ ...state, bindings });
        }).pipe(Effect.ignore),
      ),
    ),
  );
  return {
    manage,
    resolve,
    eligible,
    forget,
    observeStops: (check: StopCheck) =>
      Effect.sync(() => {
        stops = check;
        return () => {
          if (stops === check) stops = undefined;
        };
      }),
  };
});
export const layer = Layer.effect(
  WorkspaceAccounts,
  Effect.gen(function* () {
    return yield* make({
      registry: yield* ProviderRegistry,
      projects: yield* ProjectService,
      enrichment: yield* ProjectEnrichmentService,
      settings: yield* ServerSettingsService,
    });
  }),
);

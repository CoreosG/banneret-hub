// Banneret Hub: the switch's ports on the real services. A project's own default model is changed
// through ProjectService; a chat is moved with T3's provider switch (the `provider.switch` command).
import {
  CommandId,
  ProviderInstanceId,
  isProviderAvailable,
  type ModelSelection,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { loadScopes } from "../OrchestratorScope.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { isRecipeRunThread } from "../chat/LaneWake.ts";
import { makeRecipes } from "../chat/Recipes.ts";
import { isOwnThread } from "./ownership.ts";
import type { PlanRecipe } from "./switchPlan.ts";
import type { PortProject, SwitchPorts } from "./switching.ts";

export const makeLivePorts = Effect.gen(function* () {
  const projects = yield* ProjectService;
  const providers = yield* ProviderRegistry;
  const recipes = yield* makeRecipes;
  const settings = yield* ServerSettingsService;
  const threads = yield* ThreadManagementService;
  const context =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof loadScopes> | typeof readDesignations>
    >();

  // Include previous selections when applying a saved switch or undoing one after a restart.
  const switchable = Effect.fn("UsageGuard.switchable")(
    function* (from: ModelSelection | null | undefined, to: ModelSelection | null | undefined) {
      const catalog = yield* providers.getProviders;
      const config = yield* settings.getSettings;
      return [from, to].every(
        (value) =>
          !value ||
          (value.instanceId !== "claudeAgent" &&
            config.providerInstances[value.instanceId]?.driver !== "claudeAgent" &&
            !catalog.some((p) => p.instanceId === value.instanceId && p.driver === "claudeAgent")),
      );
    },
    Effect.orElseSucceed(() => false),
  );
  const scopeOf = (workspaceId: string) =>
    loadScopes().pipe(
      Effect.map((scopes) => scopes.find((scope) => scope.key === workspaceId)),
      Effect.provideContext(context),
    );

  const projectsOf = Effect.fn("UsageGuard.ports.projects")(
    function* (workspaceId: string) {
      const scope = yield* scopeOf(workspaceId);
      if (!scope) return [] as ReadonlyArray<PortProject>;
      const config = yield* settings.getSettings.pipe(Effect.orDie);
      const shells = yield* projects.listShells();
      return shells
        .filter((shell) => !shell.archivedAt && scope.contains(shell))
        .map((shell): PortProject => ({
          id: shell.id,
          title: shell.title,
          effective: resolveProjectSettings(config, shell.id, shell).settings.defaultModelSelection,
          own: config.projectSettingsOverrides[shell.id]?.defaultModelSelection ?? null,
        }));
    },
    Effect.orElseSucceed(() => [] as ReadonlyArray<PortProject>),
  );

  const threadsOf = Effect.fn("UsageGuard.ports.threads")(
    function* (workspaceId: string) {
      const scope = yield* scopeOf(workspaceId);
      if (!scope) return [];
      const inWorkspace = new Set((yield* projectsOf(workspaceId)).map((project) => project.id));
      const state = (yield* readDesignations.pipe(Effect.provideContext(context)))[scope.key];
      const orchestrators = new Set<string>(
        [state?.main, ...Object.values(state?.projects ?? {})].filter(
          (id): id is ThreadId => id !== null && id !== undefined,
        ),
      );
      const snapshot = yield* threads.getShellSnapshot({ location: "active" });
      const candidates = snapshot.threads.filter(
        (thread) =>
          (inWorkspace.has(thread.projectId) || orchestrators.has(thread.id)) &&
          // Only chats this workspace owns move: never one another machine's agent started, one
          // delegated from elsewhere, or one a guest shares.
          !isRecipeRunThread(thread.id) &&
          isOwnThread(thread),
      );
      const owned = yield* Effect.forEach(
        candidates,
        (thread) =>
          threads.getThreadRecords(thread.id, []).pipe(
            Effect.map(({ thread: record }) => (isOwnThread(thread, record) ? thread : undefined)),
            Effect.orElseSucceed(() => undefined),
          ),
        { concurrency: 8 },
      );
      return owned.flatMap((thread) =>
        thread === undefined
          ? []
          : [
              {
                id: String(thread.id),
                title: thread.title,
                modelSelection: thread.modelSelection,
                running: thread.activeRunId !== null && thread.activeRunId !== undefined,
                orchestrator: orchestrators.has(thread.id),
              },
            ],
      );
    },
    Effect.orElseSucceed(() => []),
  );

  const recipesOf = Effect.fn("UsageGuard.ports.recipes")(
    function* (workspaceId: string) {
      const scope = yield* scopeOf(workspaceId);
      if (!scope?.relayOrigin) return [];
      const inScope = new Set((yield* projectsOf(workspaceId)).map((project) => project.id));
      return (yield* recipes.list(scope.relayOrigin)).flatMap((recipe): PlanRecipe[] =>
        recipe.model_instance && recipe.model && inScope.has(recipe.project_id)
          ? [
              {
                id: recipe.id,
                title: recipe.name,
                projectId: recipe.project_id,
                own: {
                  instanceId: ProviderInstanceId.make(recipe.model_instance),
                  model: recipe.model,
                },
              },
            ]
          : [],
      );
    },
    Effect.orElseSucceed(() => []),
  );

  return {
    projects: projectsOf,
    recipes: recipesOf,
    switchRecipe: Effect.fn("UsageGuard.ports.switchRecipe")(
      function* (input: Parameters<NonNullable<SwitchPorts["switchRecipe"]>>[0]) {
        const origin = (yield* scopeOf(input.workspaceId))?.relayOrigin;
        if (
          !origin ||
          !(yield* switchable(input.before, input.after)) ||
          !(yield* projectsOf(input.workspaceId)).some((project) => project.id === input.projectId)
        )
          return false;
        return yield* recipes.switchModel({ ...input, origin, id: input.recipeId });
      },
      Effect.orElseSucceed(() => false),
    ),
    threads: threadsOf,
    setProjectDefault: Effect.fn("UsageGuard.ports.setProjectDefault")(
      function* (projectId: string, value: ModelSelection | null, key: string) {
        const id = projectId as ProjectId;
        const config = yield* settings.getSettings;
        const shell = yield* projects.getShell(id);
        if (
          shell._tag === "None" ||
          !(yield* switchable(
            resolveProjectSettings(config, id, shell.value).settings.defaultModelSelection,
            value,
          ))
        )
          return false;
        return yield* projects
          .update({
            commandId: CommandId.make(`${key}:project:${projectId}`),
            projectId: projectId as ProjectId,
            defaultModelSelection: value,
          })
          .pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          );
      },
      Effect.orElseSucceed(() => false),
    ),
    switchThread: Effect.fn("UsageGuard.ports.switchThread")(
      function* (threadId: string, value: ModelSelection, key: string) {
        const current = yield* threads.getThreadShell(threadId as ThreadId);
        if (!current || !(yield* switchable(current.modelSelection, value))) return false;
        return yield* threads
          .dispatch({
            type: "provider.switch",
            commandId: CommandId.make(`${key}:thread:${threadId}`),
            threadId: threadId as ThreadId,
            modelSelection: value,
          })
          .pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          );
      },
      Effect.orElseSucceed(() => false),
    ),
    usable: Effect.fn("UsageGuard.ports.usable")(function* (value: ModelSelection) {
      const provider = (yield* providers.getProviders).find(
        (entry) => entry.instanceId === value.instanceId,
      );
      return (
        provider !== undefined &&
        provider.driver !== "claudeAgent" &&
        provider.enabled &&
        provider.installed &&
        provider.auth.status !== "unauthenticated" &&
        isProviderAvailable(provider) &&
        exhaustedUsageWindow(provider, yield* Clock.currentTimeMillis, value.model) === undefined
      );
    }),
    defaultFallbacks: settings.getSettings.pipe(
      Effect.map((config) =>
        config.fallbackModelSelection ? [config.fallbackModelSelection] : [],
      ),
      Effect.orElseSucceed(() => []),
    ),
  } satisfies SwitchPorts;
});

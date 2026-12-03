import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { makeWorkspaceThreadListFilter } from "./workspaceThreadListFilter.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as Orchestrators from "../mcp/OrchestratorMcpService.ts";
import { Features } from "./Features.ts";
import { readDesignations } from "./OrchestratorState.ts";
import * as Workspaces from "./Workspaces.ts";

const WorkspaceListCaller = Context.Reference<McpInvocationScope | undefined>(
  "Banneret/WorkspaceListCaller",
  {
    defaultValue: () => undefined,
  },
);

const scopedThreadManagement = Layer.effect(
  ThreadManagementService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const projects = yield* ProjectService;
    const filter = yield* makeWorkspaceThreadListFilter;
    return ThreadManagementService.of({
      ...threads,
      listProjectThreads: Effect.fn("Banneret.workspaceListProjectThreads")(function* (input) {
        const caller = yield* WorkspaceListCaller;
        const listed = yield* threads.listProjectThreads(input);
        if (caller === undefined) return listed;
        if (caller.thread === undefined && caller.client?.linked) return [];
        const parent =
          caller.thread === undefined
            ? undefined
            : yield* threads
                .getThreadShell(caller.thread.threadId)
                .pipe(Effect.orElseSucceed(() => null));
        if (parent === null) return [];
        return yield* filter(projects, caller.environmentId, parent, listed).pipe(
          Effect.orElseSucceed(() => []),
        );
      }),
    });
  }),
);

// Peer forwarding uses the same thread list as a local caller.
export const layer = Layer.effect(
  Orchestrators.OrchestratorMcpService,
  Effect.gen(function* () {
    const upstream = yield* Orchestrators.OrchestratorMcpService;
    const features = yield* Features;
    // Standalone upstream toolkits can be used without a Hub state directory.
    const config = yield* Effect.serviceOption(ServerConfig);
    const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
    const path = yield* Effect.serviceOption(Path.Path);
    if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path)) return upstream;
    const context = Context.make(ServerConfig, config.value).pipe(
      Context.add(FileSystem.FileSystem, fs.value),
      Context.add(Path.Path, path.value),
    );
    return {
      ...upstream,
      listThreads: Effect.fn(function* (scope, input) {
        const page = yield* upstream
          .listThreads(scope, input)
          .pipe(Effect.provideService(WorkspaceListCaller, scope));
        const markers = yield* Effect.gen(function* () {
          const all = yield* readDesignations;
          const { workspaces } = yield* Workspaces.list();
          const result = new Map<string, string>();
          for (const workspace of workspaces) {
            if (workspace.deleted || workspace.kind !== "enterprise" || !workspace.relay) continue;
            if (!(yield* features.enabled("orchestrators", workspace.relay.origin))) continue;
            for (const [projectId, threadId] of Object.entries(all[workspace.id]?.projects ?? {}))
              result.set(projectId + "/" + threadId, workspace.relay.origin);
          }
          return result;
        }).pipe(
          Effect.provideContext(context),
          Effect.orElseSucceed(() => new Map<string, string>()),
        );
        return {
          ...page,
          threads: page.threads.map((thread) => {
            const origin = markers.get(thread.projectId + "/" + thread.threadId);
            return origin ? { ...thread, projectOrchestratorFor: origin } : thread;
          }),
        };
      }),
    } satisfies Orchestrators.OrchestratorMcpService["Service"];
  }),
).pipe(Layer.provide(Orchestrators.layer.pipe(Layer.provide(scopedThreadManagement))));

import {
  type OrchestrationV2ServerCommand,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { OrchestratorProjectionError, OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";
import {
  ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { makeCrossWorkspaceScope } from "./crossWorkspace.ts";
import { makeWorkspaceThreadListFilter } from "./workspaceThreadListFilter.ts";

const missing = (threadId: ThreadId) =>
  new OrchestratorProjectionError({
    threadId,
    cause: new ProjectionStoreThreadNotFoundError({ threadId }),
  });

const commandTargets = (command: OrchestrationV2ServerCommand) => {
  switch (command.type) {
    case "thread.create":
      return [];
    case "thread.fork":
      return [command.sourceThreadId];
    case "thread.merge_back":
      return [command.sourceThreadId, command.targetThreadId];
    default:
      return ["parentThreadId" in command ? command.parentThreadId : command.threadId];
  }
};

/** All MCP thread reads and mutations use the same membership test as list pagination. */
export const makeAgentWorkspaceThreads = Effect.fn("Banneret.makeAgentWorkspaceThreads")(function* (
  threads: ThreadManagementService["Service"],
  engine: OrchestratorV2["Service"],
  projects: Pick<ProjectService["Service"], "listShells">,
) {
  const filter = yield* makeWorkspaceThreadListFilter;
  const reachesEveryWorkspace = yield* makeCrossWorkspaceScope;
  const scope = Effect.serviceOption(McpInvocationContext).pipe(Effect.map(Option.getOrUndefined));
  const callerShell = (caller: McpInvocationScope) =>
    caller.thread === undefined
      ? Effect.undefined
      : threads.getThreadShell(caller.thread.threadId).pipe(Effect.orElseSucceed(() => null));

  const visibleThread = Effect.fn("Banneret.agentThreadMembership")(function* (
    caller: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const target = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (target === null || target.deletedAt !== null) return null;
    if (yield* reachesEveryWorkspace(caller)) return target;
    const link = caller.thread === undefined && caller.client?.linked ? caller.client : undefined;
    const fullAccessLink = link?.access === "full-access";
    if (link && !fullAccessLink && target.linkOrigin?.sessionId !== link.sessionId) return null;
    // A full-access peer has no local caller thread. Resolve the known target in its own workspace.
    const parent = fullAccessLink ? target : yield* callerShell(caller);
    if (parent?.deletedAt) return null;
    const [visible] = yield* filter(projects, caller.environmentId, parent, [target]).pipe(
      Effect.orElseSucceed(() => []),
    );
    return visible ?? null;
  });

  const requireThread = (threadId: ThreadId) =>
    scope.pipe(
      Effect.flatMap((caller) =>
        caller
          ? visibleThread(caller, threadId).pipe(Effect.map((thread) => thread !== null))
          : Effect.succeed(true),
      ),
    );

  const checkedWith = <A, E, R, F>(
    threadId: ThreadId,
    operation: Effect.Effect<A, E, R>,
    notFound: (id: ThreadId) => F,
  ) =>
    requireThread(threadId).pipe(
      Effect.flatMap((allowed): Effect.Effect<A, E | F, R> =>
        allowed ? operation : Effect.fail(notFound(threadId)),
      ),
    );

  const checked = <A, E, R>(threadId: ThreadId, operation: Effect.Effect<A, E, R>) =>
    checkedWith(threadId, operation, missing);

  const checkCommand = <A, E, R>(
    command: OrchestrationV2ServerCommand,
    operation: Effect.Effect<A, E, R>,
  ) =>
    Effect.forEach(commandTargets(command), (id) => checked(id, Effect.void), {
      discard: true,
    }).pipe(Effect.andThen(operation));

  const filterIds = (ids: ReadonlyArray<ThreadId>) => Effect.filter(ids, requireThread);
  const protectReads = (
    service: Pick<
      OrchestratorV2["Service"],
      | "getThreadShell"
      | "getThreadRecords"
      | "getThreadProjection"
      | "getTimelinePage"
      | "getThreadHistoryPage"
      | "getMessagesById"
      | "getMessageCount"
      | "getRunCount"
      | "getThreadSnapshot"
      | "getThreadSnapshotWindow"
      | "getThreadTitles"
      | "getThreadLinkMetadata"
      | "getAgentAwarenessSnapshot"
      | "searchThread"
      | "searchThreadStream"
    >,
  ) =>
    ({
      getThreadShell: (id) =>
        scope.pipe(
          Effect.flatMap((caller) =>
            caller ? visibleThread(caller, id) : service.getThreadShell(id),
          ),
        ),
      getThreadRecords: (id, fields, options) =>
        checked(id, service.getThreadRecords(id, fields, options)),
      getThreadProjection: (id) => checked(id, service.getThreadProjection(id)),
      getTimelinePage: (id, options) => checked(id, service.getTimelinePage(id, options)),
      getThreadHistoryPage: (id, ...args) => checked(id, service.getThreadHistoryPage(id, ...args)),
      getMessagesById: (id, ids) => checked(id, service.getMessagesById(id, ids)),
      getMessageCount: (id) => checked(id, service.getMessageCount(id)),
      getRunCount: (id) => checked(id, service.getRunCount(id)),
      getThreadSnapshot: (id) => checked(id, service.getThreadSnapshot(id)),
      getThreadSnapshotWindow: (id, options) =>
        checked(id, service.getThreadSnapshotWindow(id, options)),
      getThreadTitles: (ids) => filterIds(ids).pipe(Effect.flatMap(service.getThreadTitles)),
      getThreadLinkMetadata: (ids) =>
        filterIds(ids).pipe(Effect.flatMap(service.getThreadLinkMetadata)),
      getAgentAwarenessSnapshot: (id) =>
        id === undefined
          ? service.getAgentAwarenessSnapshot(id)
          : checked(id, service.getAgentAwarenessSnapshot(id)),
      searchThread: (input) => checked(input.threadId, service.searchThread(input)),
      searchThreadStream: (input) =>
        Stream.unwrap(checked(input.threadId, Effect.succeed(service.searchThreadStream(input)))),
    }) satisfies typeof service;

  const notFoundInProject =
    (input: { readonly projectId: ProjectId; readonly threadId: ThreadId }) => () =>
      new ThreadManagementThreadNotFoundError(input);
  const orchestrator: OrchestratorV2["Service"] = {
    ...engine,
    ...protectReads(engine),
    dispatch: (command) => checkCommand(command, engine.dispatch(command)),
  };
  const management: ThreadManagementService["Service"] = {
    ...threads,
    ...protectReads(threads),
    dispatch: (command) => checkCommand(command, threads.dispatch(command)),
    getProjectThreadRecords: (input, fields, options) =>
      checkedWith(
        input.threadId,
        threads.getProjectThreadRecords(input, fields, options),
        notFoundInProject(input),
      ),
    getThreadTranscript: (id) => checked(id, threads.getThreadTranscript(id)),
    getTurnItem: (input) => checked(input.threadId, threads.getTurnItem(input)),
    sendToThread: (input) =>
      checkedWith(input.threadId, threads.sendToThread(input), notFoundInProject(input)),
    waitForThread: (input) =>
      checkedWith(input.threadId, threads.waitForThread(input), notFoundInProject(input)),
    interruptThread: (input) =>
      checkedWith(input.threadId, threads.interruptThread(input), notFoundInProject(input)),
    listProjectThreads: Effect.fn("Banneret.workspaceListProjectThreads")(function* (input) {
      const caller = yield* scope;
      const listed = yield* threads.listProjectThreads(input);
      if (caller === undefined || (yield* reachesEveryWorkspace(caller))) return listed;
      if (caller.thread === undefined && caller.client?.linked) return [];
      return yield* filter(projects, caller.environmentId, yield* callerShell(caller), listed).pipe(
        Effect.orElseSucceed(() => []),
      );
    }),
  };
  return [ThreadManagementService.of(management), OrchestratorV2.of(orchestrator)] as const;
});

export const scopedThreads = Layer.effectContext(
  Effect.gen(function* () {
    const [threads, engine] = yield* makeAgentWorkspaceThreads(
      yield* ThreadManagementService,
      yield* OrchestratorV2,
      yield* ProjectService,
    );
    return Context.make(ThreadManagementService, threads).pipe(Context.add(OrchestratorV2, engine));
  }),
);

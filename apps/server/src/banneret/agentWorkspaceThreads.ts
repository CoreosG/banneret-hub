import { anyWorkspacePolicy } from "./workspacePolicy.ts";
import {
  isPrivateThread,
  makePersonaDelegates,
  publicThread,
  relocatingCommands,
} from "./chat/recipeSetupPrivacy.ts";
import {
  DEFAULT_WORKSPACE_LABEL,
  linkOriginIsFenced,
  OrchestrationV2ForceStopThreadError,
  type BanneretWorkspace,
  type OrchestrationV2ServerCommand,
  OrchestrationV2StopWorkflowError,
  type OrchestrationV2ThreadShell as ThreadShell,
  type ProjectId,
  ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
} from "@t3tools/contracts";
import { isLinkedThread } from "./linkedThread.ts";
import { chunksOf } from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { SqlClient } from "effect/sql/SqlClient";
import { ServerConfig } from "../config.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { OrchestratorProjectionError, OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";
import {
  ThreadManagementBackgroundWaitError,
  ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { LegacyV1ThreadImportError } from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { ThreadSearch, type ThreadSearchHit } from "../orchestration-v2/ThreadSearch.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { makeCrossWorkspaceScope } from "./crossWorkspace.ts";
import { makeThreadGroupsFor } from "./threadGroupWorkspaces.ts";
import { readForMemory } from "./Workspaces.ts";
import { LocalCliSendDispatch } from "./localCliDispatch.ts";
import {
  LocalThreadCliCall,
  localCliLookupFailed,
  localCliWorkspaceAllowed,
  makeLocalThreadCliScope,
  type LocalCliWorkspaceSelection,
} from "./localThreadCli.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";
import { makePeerReach, peerReachFields, type PeerReachOp } from "./crossWorkspacePeers.ts";
import { wasConfirmedDevice } from "./personSession.ts";
import { isPairedAgentSender } from "./peerAgentSender.ts";
import { isLiveIncomingPeer } from "./peerLinkEnvironment.ts";
import { PeerThreadCall } from "./peerThreadCall.ts";
import {
  filterPeerThreadWorkspaces,
  makeThreadWorkspace,
  makeWorkspaceResolver,
  makeWorkspaceThreadListFilter,
} from "./workspaceThreadListFilter.ts";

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
  const groups = yield* makeThreadGroupsFor(threads, projects);
  const filter = yield* makeWorkspaceThreadListFilter;
  const reachesEveryWorkspace = yield* makeCrossWorkspaceScope;
  const cliWorkspace = yield* makeLocalThreadCliScope;
  const resolveWorkspaces = yield* makeWorkspaceResolver;
  const ownership = yield* Effect.context<Effect.Services<typeof readScratchOwners>>();
  const folders = yield* ManagedProjectFolders;
  const scratchOwners = readScratchOwners.pipe(Effect.provideContext(ownership), Effect.option);
  const workspaceFile = yield* Effect.context<Effect.Services<typeof readForMemory>>();
  // An unreadable list may hold a company workspace.
  const noWorkspaces = readForMemory.pipe(
    Effect.provideContext(workspaceFile),
    Effect.map((workspaces) => workspaces.length === 0),
    Effect.orElseSucceed(() => false),
  );
  // Cross-workspace reach still requires a workspace for No project threads.
  const assigned = <T extends Pick<ThreadShell, "id" | "projectId">>(targets: ReadonlyArray<T>) =>
    Effect.flatMap(scratchOwners, (owners) =>
      Option.match(owners, {
        onSome: (known) =>
          Effect.succeed(
            targets.filter(
              (target) => publicThread(target) && known[target.id] !== UNASSIGNED_SCRATCH_OWNER,
            ),
          ),
        onNone: () =>
          Effect.filter(targets.filter(publicThread), (target) =>
            folders.isScratchProject(target.projectId).pipe(Effect.map((scratch) => !scratch)),
          ),
      }),
    );
  const { reach: peerReach, grantedSender } = yield* makePeerReach;
  const sql = yield* SqlClient;
  const delegatesOf = yield* makePersonaDelegates;
  const config = yield* ServerConfig;
  const threadWorkspace = yield* makeThreadWorkspace;
  const scope = Effect.serviceOption(McpInvocationContext).pipe(Effect.map(Option.getOrUndefined));
  const localCliWorkspace = Effect.fn("Banneret.localCliWorkspace")(function* (
    caller: McpInvocationScope,
  ) {
    const call = yield* LocalThreadCliCall;
    if (call === undefined) return undefined;
    const selection = yield* cliWorkspace(caller);
    if (selection === localCliLookupFailed) yield* Ref.set(call.lookupFailed, true);
    return selection;
  });
  const localCliThreads = Effect.fn("Banneret.localCliThreads")(function* <T extends ThreadShell>(
    caller: McpInvocationScope,
    selected: LocalCliWorkspaceSelection,
    targets: ReadonlyArray<T>,
  ) {
    const call = yield* LocalThreadCliCall;
    if (call === undefined || selected === localCliLookupFailed) return [];
    const owned = yield* assigned(
      targets.filter(
        (thread) =>
          thread.deletedAt === null &&
          (thread.linkOrigin == null || !linkOriginIsFenced(thread.linkOrigin)),
      ),
    );
    if (owned.length === 0) return owned;
    const resolved = yield* resolveWorkspaces(projects, caller.environmentId, owned, {
      requireKnownIdentity: true,
      confirmRepositoryAbsence: true,
    }).pipe(Effect.option);
    const workspaceUnknown =
      "The Hub could not resolve the thread's workspace. Check the project's workspace and repository in the Hub app.";
    const named = (id: ThreadId) => call.namesRun === true || call.target === id;
    const refuse = (id: ThreadId, message: string) =>
      named(id) && call.targetRefusal !== undefined
        ? Ref.set(call.targetRefusal, message)
        : Effect.void;
    if (Option.isNone(resolved)) {
      for (const { id } of owned) yield* refuse(id, workspaceUnknown);
      return [];
    }
    const workspaceOf = resolved.value ?? (() => null);
    const candidates: { thread: T; workspace: BanneretWorkspace | null; matches: boolean }[] = [];
    for (const thread of owned) {
      const workspace = workspaceOf(thread);
      if (workspace === undefined) {
        yield* refuse(thread.id, workspaceUnknown);
        continue;
      }
      const matches = selected === null || (workspace?.id ?? "personal") === selected;
      if (!matches && !named(thread.id)) continue;
      // The shell only counts pending guest messages. Read the share itself, even when it is empty.
      const records = yield* engine.getThreadRecords(thread.id, []).pipe(Effect.option);
      if (Option.isNone(records) || records.value.thread.guestShare != null) continue;
      candidates.push({ thread, workspace, matches });
    }
    // Authorize each workspace once for this result, after reading the local candidates.
    const allowed = new Set(
      yield* Effect.filter(
        new Set(candidates.map(({ workspace }) => workspace)),
        localCliWorkspaceAllowed,
      ),
    );
    const visible: T[] = [];
    for (const { thread, workspace, matches } of candidates) {
      if (!allowed.has(workspace)) {
        yield* refuse(
          thread.id,
          `This machine could not verify membership in ${workspace?.name ?? "the thread's workspace"}. Check its connection and enrolment in the Hub app.`,
        );
        continue;
      }
      if (matches) {
        visible.push(thread);
        call.listWorkspaceNames?.set(thread.id, workspace?.name ?? DEFAULT_WORKSPACE_LABEL);
      } else {
        yield* Ref.set(call.outsideWorkspace, true);
      }
    }
    return visible;
  });
  const callerShell = (caller: McpInvocationScope) =>
    caller.thread === undefined
      ? Effect.undefined
      : threads.getThreadShell(caller.thread.threadId).pipe(Effect.orElseSucceed(() => null));

  const linkOf = (caller: McpInvocationScope) =>
    caller.thread === undefined && caller.client?.linked ? caller.client : undefined;

  const peerCallFor = (caller: McpInvocationScope) =>
    Effect.map(PeerThreadCall, (call) =>
      call && call.sessionId === linkOf(caller)?.sessionId ? call : undefined,
    );

  const confirmedPeerLink = Effect.fn("Banneret.confirmedThreadLink")(function* (
    sessionId: string,
  ) {
    // A link belongs to no workspace here, so any workspace that asks counts.
    if (
      !(yield* anyWorkspacePolicy("crossWorkspaceGrants")) ||
      !(yield* anyWorkspacePolicy("deviceConfirmation"))
    )
      return false;
    if (!(yield* wasConfirmedDevice(sessionId).pipe(Effect.provideService(ServerConfig, config))))
      return false;
    return yield* isLiveIncomingPeer(sql, sessionId).pipe(Effect.orElseSucceed(() => false));
  });

  const verifiedSender = (
    caller: McpInvocationScope,
    link: NonNullable<ReturnType<typeof linkOf>>,
  ) => isPairedAgentSender(link, caller.environmentId).pipe(Effect.provideService(SqlClient, sql));

  const ownerLink = Effect.fn("Banneret.ownerThreadLink")(function* (caller: McpInvocationScope) {
    const link = linkOf(caller);
    // Outside MCP clients can forward through the source's bearer, but have no source thread.
    if (link?.access !== "full-access" || !link.senderThread || !(yield* peerCallFor(caller)))
      return false;
    // Confirmation is policy-gated, so the host signature is read only where a policy asks for it.
    return (yield* confirmedPeerLink(link.sessionId)) && (yield* verifiedSender(caller, link));
  });

  const markPeerRefusal = Effect.fn("Banneret.markPeerThreadRefusal")(function* (
    caller: McpInvocationScope,
    threadId?: ThreadId,
  ) {
    const call = yield* peerCallFor(caller);
    const link = linkOf(caller);
    if (!call || !link || (threadId === undefined ? !call.list : call.target !== threadId)) return;
    if (
      threadId !== undefined &&
      link.access === "full-access" &&
      (yield* grantedSender(link).pipe(Effect.orElseSucceed(() => undefined)))
    )
      return;
    // Below Full access a link reaches only its own link's threads, with or without grant policy.
    if (threadId !== undefined && link.access !== "full-access")
      return yield* Ref.set(call.refusal, "access");
    if (!(yield* anyWorkspacePolicy("crossWorkspaceGrants"))) return;
    if (link.access !== "full-access") return yield* Ref.set(call.refusal, "access");
    if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) return;
    if ((yield* confirmedPeerLink(link.sessionId)) && !(yield* verifiedSender(caller, link)))
      return yield* Ref.set(call.refusal, "agent");
    yield* Ref.set(call.refusal, "unconfirmed");
  });

  /**
   * An agent in a thread a peer link started acts for that link: the link's discovery rule, never
   * this machine's. Launches record no sending thread, so no link grant applies to it.
   */
  const actingFor = Effect.fn("Banneret.linkActingCaller")(function* (caller: McpInvocationScope) {
    if (caller.thread === undefined) return caller;
    const shell = yield* callerShell(caller);
    const origin = shell?.linkOrigin;
    // A thread moved here over a full-access link, or adopted, acts as a local thread.
    if (shell == null || origin === undefined || !isLinkedThread(shell)) return caller;
    return {
      ...caller,
      thread: undefined,
      client: {
        sessionId: origin.sessionId,
        label: origin.label,
        // An origin stamped before access was recorded stays fenced (linkOriginIsFenced).
        access: origin.access ?? "approval-required",
        linked: true,
      },
    } satisfies McpInvocationScope;
  });

  /** Which of `targets` the caller may reach. Every read, write and search goes through here. */
  const visibleAmong = Effect.fn("Banneret.agentThreadMembership")(function* <
    T extends ThreadShell,
  >(caller: McpInvocationScope, targets: ReadonlyArray<T>) {
    const live = targets.filter((target) => target.deletedAt === null && publicThread(target));
    if (live.length === 0) return live;
    if (yield* reachesEveryWorkspace(caller)) return yield* assigned(live);
    const link = linkOf(caller);
    if (link)
      return yield* filterPeerThreadWorkspaces(
        filter,
        projects,
        caller.environmentId,
        link.access,
        link.access === "full-access"
          ? live
          : live.filter((target) => target.linkOrigin?.sessionId === link.sessionId),
      );
    const parent = yield* callerShell(caller);
    if (parent?.deletedAt) return [];
    return yield* filter(projects, caller.environmentId, parent, live).pipe(
      Effect.orElseSucceed(() => []),
    );
  });

  /**
   * Which of `targets` the caller may find without naming them: search, lists, events. A peer
   * link finds only work its own link started, whatever its access; reaching a thread by id is
   * `visibleAmong`'s rule.
   */
  const discoverableAmong = <T extends ThreadShell>(
    caller: McpInvocationScope,
    targets: ReadonlyArray<T>,
  ) =>
    Effect.flatMap(reachesEveryWorkspace(caller), (every) => {
      const link = linkOf(caller);
      return every || link === undefined
        ? visibleAmong(caller, targets)
        : visibleAmong(
            caller,
            targets.filter((target) => target.linkOrigin?.sessionId === link.sessionId),
          );
    });

  /** A thread named by ID. A linked peer outside its own link's threads needs a grant. */
  const visibleThread = Effect.fn("Banneret.agentThreadVisible")(function* (
    caller: McpInvocationScope,
    threadId: ThreadId,
    op: PeerReachOp,
    reachSelf = true,
  ) {
    const self = reachSelf && caller.thread?.threadId === threadId;
    const owner = op !== "command" && (yield* ownerLink(caller));
    caller = yield* actingFor(caller);
    const target = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    // A thread hidden from every agent (a private chat or one it delegated, or a No project thread
    // nobody has assigned) still reaches itself.
    if (self && target?.deletedAt === null && (yield* assigned([target])).length === 0)
      return target;
    if (target === null) {
      if (!owner) yield* markPeerRefusal(caller, threadId);
      return null;
    }
    if (owner) {
      const [reachable] = yield* assigned(target.deletedAt === null ? [target] : []);
      if (op === "wait-result" && reachable && !(yield* ownerLink(caller))) return null;
      return reachable ?? null;
    }
    if (op === "read" || op === "send" || op === "wait" || op === "wait-result") {
      const selected = yield* localCliWorkspace(caller);
      if (selected !== undefined) {
        const [local] = yield* localCliThreads(caller, selected, [target]);
        return local ?? null;
      }
    }
    const [visible] = yield* visibleAmong(caller, [target]);
    const link = linkOf(caller);
    if (link === undefined) return visible ?? null;
    const workspace = threadWorkspace(projects, caller.environmentId, visible ?? target).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (visible === undefined) {
      // Below Full access a link reaches only its own link's threads; no grant widens that.
      if (target.deletedAt === null) {
        yield* Effect.logInfo(
          "Denied cross-workspace access",
          peerReachFields(link, target, op, yield* workspace),
        );
      }
      yield* markPeerRefusal(caller, threadId);
      return null;
    }
    if (yield* peerReach(link, visible, op, workspace)) return visible;
    yield* markPeerRefusal(caller, threadId);
    return null;
  });

  const loadThreadShells = Effect.fn("Banneret.loadThreadShells")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    const shells = yield* Effect.forEach(new Set(threadIds), (id) =>
      threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null)),
    );
    return shells.filter((shell): shell is ThreadShell => shell !== null);
  });

  /** The ids among `threadIds` that `caller` may discover. */
  const discoverableIds = Effect.fn("Banneret.discoverableThreadIds")(function* (
    caller: McpInvocationScope,
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    caller = yield* actingFor(caller);
    const known = yield* loadThreadShells(threadIds);
    return new Set((yield* discoverableAmong(caller, known)).map((shell) => shell.id));
  });

  /**
   * Whether `caller` may discover each item, given the threads it names. An item naming no thread
   * belongs to no workspace a peer link can see. A caller reaching every workspace sees all of
   * them, deleted and remote threads included.
   */
  const discoverableItems = Effect.fn("Banneret.discoverableItems")(function* (
    caller: McpInvocationScope,
    items: ReadonlyArray<ReadonlyArray<ThreadId>>,
  ) {
    const owner = yield* ownerLink(caller);
    caller = yield* actingFor(caller);
    const cli = yield* localCliWorkspace(caller);
    // With no workspace set up there is nothing to limit but a link and an explicit --workspace, so
    // items naming a deleted or remote thread show, as in stock T3.
    const unlimited = linkOf(caller) === undefined && !cli && (yield* noWorkspaces);
    if (owner || unlimited || (yield* reachesEveryWorkspace(caller))) {
      const owners = yield* scratchOwners;
      if (Option.isSome(owners)) {
        const delegates = yield* delegatesOf([...new Set(items.flat())]);
        return items.map((ids) =>
          ids.every(
            (id) =>
              owners.value[id] !== UNASSIGNED_SCRATCH_OWNER &&
              !isPrivateThread(id) &&
              !delegates.has(id),
          ),
        );
      }
      const shells = yield* loadThreadShells([...new Set(items.flat())]);
      const known = new Set((yield* assigned(shells)).map((shell) => shell.id));
      return items.map((ids) => ids.every((id) => known.has(id)));
    }
    // The local CLI reaches what its thread commands reach: by current membership, within --workspace.
    const ids =
      cli === undefined
        ? yield* discoverableIds(caller, items.flat())
        : new Set(
            (yield* localCliThreads(caller, cli, yield* loadShellBatches(items.flat()))).map(
              (shell) => shell.id,
            ),
          );
    return items.map((threads) =>
      threads.length === 0 ? linkOf(caller) === undefined : threads.every((id) => ids.has(id)),
    );
  });

  /**
   * Whether `caller` may discover each scheduled task bound to no thread. A link finds the tasks it
   * created. A local caller finds those created from a thread in its workspace, or, with no creating
   * thread recorded, those that work in a project of its workspace.
   */
  const discoverableUnbound = Effect.fn("Banneret.discoverableUnbound")(function* (
    scope: McpInvocationScope,
    items: ReadonlyArray<UnboundTask>,
  ) {
    const caller = yield* actingFor(scope);
    if (yield* reachesEveryWorkspace(caller)) return items.map(() => true);
    const link = linkOf(caller);
    if (link !== undefined) return items.map((item) => item.creator?.linkId === link.sessionId);
    const parent = yield* callerShell(caller);
    if (parent?.deletedAt) return items.map(() => false);
    const subjects = yield* Effect.forEach(items, (item) =>
      Effect.gen(function* () {
        const creatorId = item.creator?.threadId;
        const creator = creatorId
          ? yield* threads.getThreadShell(creatorId).pipe(Effect.orElseSucceed(() => null))
          : null;
        // Each its own object, so one creator of several tasks is checked for each.
        return {
          id: creator?.id ?? ThreadId.make(`scheduled-task:${item.id}`),
          projectId: creator?.projectId ?? item.projectId,
        };
      }),
    );
    const shown = new Set(
      yield* filter(projects, caller.environmentId, parent, subjects).pipe(
        Effect.orElseSucceed(() => []),
      ),
    );
    return subjects.map((subject) => shown.has(subject));
  });

  /** Who creates a scheduled task, for `discoverableUnbound`. */
  const creatorOf = (scope: McpInvocationScope) =>
    Effect.map(actingFor(scope), (caller): TaskCreator => ({
      threadId: caller.thread?.threadId ?? null,
      linkId: linkOf(caller)?.sessionId ?? null,
    }));

  const loadShellBatches = Effect.fn("Banneret.loadShellBatches")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    const batches = yield* Effect.forEach(
      chunksOf([...new Set(threadIds)], SEARCH_SHELL_BATCH),
      (ids) =>
        threads.getShellSnapshot({ threadIds: ids }).pipe(
          Effect.map(({ threads: active, archivedThreads }) => [...active, ...archivedThreads]),
          // A bad projection must not hide the rest of the batch.
          Effect.catch(() => loadThreadShells(ids)),
        ),
    );
    return batches.flat();
  });

  const searchShells = Effect.fn("Banneret.discoverableSearchShells")(function* (
    threadIds: ReadonlyArray<ThreadId>,
    caller: McpInvocationScope | undefined,
  ) {
    const effectiveCaller = caller === undefined ? undefined : yield* actingFor(caller);
    const shells = yield* loadShellBatches(threadIds);
    return effectiveCaller === undefined
      ? shells
      : yield* discoverableAmong(effectiveCaller, shells);
  });

  const searchScope = {
    visibleIds: (ids: ReadonlyArray<ThreadId>) =>
      Effect.flatMap(scope, (caller) =>
        caller === undefined
          ? Effect.succeed(new Set(ids))
          : Effect.map(
              searchShells(ids, caller),
              (shells) => new Set(shells.map((shell) => shell.id)),
            ),
      ),
    visibleShells: (ids: ReadonlyArray<ThreadId>) =>
      Effect.flatMap(scope, (caller) => searchShells(ids, caller)).pipe(
        Effect.map((shells) => new Map(shells.map((shell) => [shell.id, shell]))),
      ),
  };

  const requireThread = (threadId: ThreadId, op: PeerReachOp = "read", reachSelf = true) =>
    scope.pipe(
      Effect.flatMap((caller) =>
        caller
          ? visibleThread(caller, threadId, op, reachSelf).pipe(
              Effect.map((thread) => thread !== null),
            )
          : Effect.succeed(true),
      ),
    );

  const checkedWith = <A, E, R, F>(
    threadId: ThreadId,
    operation: Effect.Effect<A, E, R>,
    notFound: (id: ThreadId) => F,
    op: PeerReachOp = "read",
  ) =>
    requireThread(threadId, op).pipe(
      Effect.flatMap((allowed): Effect.Effect<A, E | F, R> =>
        allowed ? operation : Effect.fail(notFound(threadId)),
      ),
    );

  const checked = <A, E, R>(
    threadId: ThreadId,
    operation: Effect.Effect<A, E, R>,
    op: PeerReachOp = "read",
  ) => checkedWith(threadId, operation, missing, op);

  const checkCommand = <A, E, R>(
    command: OrchestrationV2ServerCommand,
    operation: Effect.Effect<A, E, R>,
  ) => {
    // Reaching itself never lets a hidden thread copy or move its conversation out of hiding.
    const stays = !relocatingCommands.has(command.type) && command.type !== "thread.merge_back";
    // The local CLI answers a waiting question as part of `thread send`, so it reaches what a send does.
    const reach: Effect.Effect<PeerReachOp> =
      command.type === "runtime-request.respond"
        ? Effect.map(cliCaller, (cli) => (cli ? "send" : "command"))
        : Effect.succeed("command");
    return Effect.flatMap(reach, (op) =>
      Effect.forEach(
        commandTargets(command),
        (id) =>
          requireThread(id, op, stays).pipe(
            Effect.flatMap((allowed) => (allowed ? Effect.void : Effect.fail(missing(id)))),
          ),
        { discard: true },
      ),
    ).pipe(Effect.andThen(operation));
  };

  const filterIds = (ids: ReadonlyArray<ThreadId>) => Effect.filter(ids, (id) => requireThread(id));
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
          Effect.flatMap((caller) => {
            if (!caller || (isPrivateThread(id) && caller.thread?.threadId === id)) {
              return service.getThreadShell(id);
            }
            return visibleThread(caller, id, "read").pipe(
              Effect.flatMap((thread) =>
                thread === null
                  ? Effect.succeed(null)
                  : groups
                      .hideForeignGroups(caller, [thread])
                      .pipe(Effect.map(([shown]) => shown ?? null)),
              ),
            );
          }),
        ),
      getThreadRecords: (id, fields, options) =>
        checked(id, service.getThreadRecords(id, fields, options)).pipe(
          Effect.flatMap(reachableTransfers),
        ),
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

  /** Records keep only the context transfers whose both threads the caller may reach. */
  const reachableTransfers = Effect.fn("Banneret.reachableTransfers")(function* <A>(records: A) {
    if (typeof records !== "object" || records === null || !("contextTransfers" in records))
      return records;
    const transfers = records.contextTransfers as ReadonlyArray<{
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    }>;
    if (!Array.isArray(transfers) || (yield* scope) === undefined) return records;
    const kept = yield* Effect.filter(transfers, (transfer) =>
      Effect.map(
        Effect.all([
          requireThread(transfer.sourceThreadId),
          requireThread(transfer.targetThreadId),
        ]),
        ([source, target]) => source && target,
      ),
    );
    return { ...records, contextTransfers: kept } as A;
  });

  const notFoundInProject =
    (input: { readonly projectId: ProjectId; readonly threadId: ThreadId }) => () =>
      new ThreadManagementThreadNotFoundError(input);

  const recheckLocalCliThread = Effect.fn("Banneret.recheckLocalCliThread")(function* (
    caller: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const selection = yield* localCliWorkspace(caller);
    if (selection === undefined || selection === localCliLookupFailed) return false;
    const target = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (target === null) return false;
    return (yield* localCliThreads(caller, selection, [target])).length > 0;
  });
  const cliCaller = Effect.gen(function* () {
    const caller = yield* scope;
    return caller && (yield* localCliWorkspace(caller)) !== undefined ? caller : undefined;
  });
  const orchestrator: OrchestratorV2["Service"] = {
    ...engine,
    ...protectReads(engine),
    dispatch: (command) => checkCommand(command, groups.guard(command, engine.dispatch)),
  };
  const management: ThreadManagementService["Service"] = {
    ...threads,
    ...protectReads(threads),
    dispatch: (command) => checkCommand(command, groups.guard(command, threads.dispatch)),
    getShellSnapshot: Effect.fn("Banneret.workspaceShellSnapshot")(function* (options) {
      const snapshot = yield* threads.getShellSnapshot(options);
      const caller = yield* scope;
      if (caller === undefined) return snapshot;
      return {
        ...snapshot,
        threads: yield* groups.hideForeignGroups(caller, snapshot.threads),
        archivedThreads: yield* groups.hideForeignGroups(caller, snapshot.archivedThreads),
      };
    }),
    getProjectThreadRecords: (input, fields, options) =>
      checkedWith(
        input.threadId,
        threads.getProjectThreadRecords(input, fields, options),
        notFoundInProject(input),
      ).pipe(Effect.flatMap(reachableTransfers)),
    getThreadTranscript: (id) => checked(id, threads.getThreadTranscript(id)),
    getTurnItem: (input) => checked(input.threadId, threads.getTurnItem(input)),
    sendToThread: Effect.fn("Banneret.scopedSendToThread")(function* (input) {
      const caller = yield* cliCaller;
      const peer = yield* scope;
      const recheck = caller
        ? recheckLocalCliThread(caller, input.threadId)
        : peer && (yield* peerCallFor(peer))
          ? visibleThread(peer, input.threadId, "send").pipe(
              Effect.map((thread) => thread !== null),
            )
          : undefined;
      const send = threads.sendToThread(input);
      return yield* checkedWith(
        input.threadId,
        recheck === undefined
          ? send
          : send.pipe(
              Effect.provideService(LocalCliSendDispatch, {
                target: input.threadId,
                recheck,
              }),
            ),
        notFoundInProject(input),
        "send",
      );
    }),
    waitForThread: Effect.fn("Banneret.scopedWaitForThread")(function* (input) {
      const caller = yield* cliCaller;
      const result = yield* checkedWith(
        input.threadId,
        threads.waitForThread(input),
        notFoundInProject(input),
        "wait",
      );
      if (caller) {
        if (!(yield* recheckLocalCliThread(caller, input.threadId)))
          return yield* notFoundInProject(input)();
        return result;
      }
      return yield* checkedWith(
        input.threadId,
        Effect.succeed(result),
        notFoundInProject(input),
        "wait-result",
      );
    }),
    interruptThread: (input) =>
      checkedWith(
        input.threadId,
        threads.interruptThread(input),
        notFoundInProject(input),
        "interrupt",
      ),
    // Every other change to a named thread passes the same check before it touches the thread.
    stopWorkflow: (input) =>
      checkedWith(
        input.threadId,
        threads.stopWorkflow(input),
        () => new OrchestrationV2StopWorkflowError({ ...input, reason: "not-running" }),
        "command",
      ),
    forceStopThread: (input, options) =>
      checkedWith(
        input.threadId,
        threads.forceStopThread(input, options),
        () => new OrchestrationV2ForceStopThreadError({ threadId: input.threadId }),
        "command",
      ),
    isRunTurnOpen: (input) =>
      checkedWith(
        input.threadId,
        threads.isRunTurnOpen(input),
        () => new OrchestrationV2ForceStopThreadError({ threadId: input.threadId }),
      ),
    awaitBackgroundTasks: (input) =>
      checkedWith(
        input.threadId,
        threads.awaitBackgroundTasks(input),
        () =>
          new ThreadManagementBackgroundWaitError({
            threadId: input.threadId,
            reason: "unmatched",
          }),
        "wait",
      ),
    submitRunOutput: (input) => checked(input.threadId, threads.submitRunOutput(input), "command"),
    settleAfterRun: (input) => checked(input.threadId, threads.settleAfterRun(input), "command"),
    settleThread: (input) => checked(input.threadId, threads.settleThread(input), "command"),
    stopDelegatedTasks: (input) =>
      checked(input.threadId, threads.stopDelegatedTasks(input), "command"),
    ensureLegacyTranscript: (id) =>
      checkedWith(
        id,
        threads.ensureLegacyTranscript(id),
        () => new LegacyV1ThreadImportError({ operation: "import", threadId: id }),
      ),
    listProjectThreads: Effect.fn("Banneret.workspaceListProjectThreads")(function* (input) {
      const scoped = yield* scope;
      const caller = scoped && (yield* actingFor(scoped));
      const listed = yield* threads.listProjectThreads(input);
      if (caller === undefined) return listed;
      if (scoped && (yield* ownerLink(scoped))) return yield* assigned(listed);
      const selected = yield* localCliWorkspace(caller);
      if (selected !== undefined) {
        const shells = yield* loadShellBatches(listed.map((thread) => thread.id));
        const local = yield* localCliThreads(caller, selected, shells);
        const ids = new Set(local.map((thread) => thread.id));
        return listed.filter((thread) => ids.has(thread.id));
      }
      if (yield* reachesEveryWorkspace(caller)) return yield* assigned(listed);
      if (linkOf(caller)) {
        const ids = yield* discoverableIds(
          caller,
          listed.map((thread) => thread.id),
        );
        if (ids.size === 0) yield* markPeerRefusal(caller);
        return listed.filter((thread) => ids.has(thread.id));
      }
      return yield* filter(projects, caller.environmentId, yield* callerShell(caller), listed).pipe(
        Effect.orElseSucceed(() => []),
      );
    }),
  };
  const canWaitOn = (caller: McpInvocationScope, threadId: ThreadId) =>
    visibleThread(caller, threadId, "wait-result").pipe(Effect.map((thread) => thread !== null));

  return [
    ThreadManagementService.of(management),
    OrchestratorV2.of(orchestrator),
    searchScope,
    discoverableItems,
    discoverableUnbound,
    creatorOf,
    canWaitOn,
  ] as const;
});

/** The thread and link a scheduled task was created from; null where there was none. */
export interface TaskCreator {
  readonly threadId: ThreadId | null;
  readonly linkId: string | null;
}

/** A scheduled task bound to no thread, with its creator when one was recorded. */
export interface UnboundTask {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly creator: TaskCreator | undefined;
}

/** Which threads an MCP caller may discover, for Banneret wrappers outside `scopedThreads`. */
export class ThreadDiscovery extends Context.Service<
  ThreadDiscovery,
  {
    readonly discoverableItems: (
      caller: McpInvocationScope,
      items: ReadonlyArray<ReadonlyArray<ThreadId>>,
    ) => Effect.Effect<ReadonlyArray<boolean>>;
    readonly discoverableUnbound: (
      caller: McpInvocationScope,
      items: ReadonlyArray<UnboundTask>,
    ) => Effect.Effect<ReadonlyArray<boolean>>;
    readonly creatorOf: (caller: McpInvocationScope) => Effect.Effect<TaskCreator>;
    readonly canWaitOn: (caller: McpInvocationScope, threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/banneret/agentWorkspaceThreads/ThreadDiscovery") {}

const SEARCH_SHELL_BATCH = 50;

/**
 * Search finds only threads the caller could read: hits outside its reach are dropped before the
 * limit cuts, and the title and message slots are shared out as `searchThreads` shares them.
 */
const scopedThreadSearch = (
  search: ThreadSearch["Service"],
  searchScope: {
    readonly visibleIds: (ids: ReadonlyArray<ThreadId>) => Effect.Effect<ReadonlySet<ThreadId>>;
    readonly visibleShells: (
      ids: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ReadonlyMap<ThreadId, ThreadShell>>;
  },
) => {
  /**
   * Message hits past the ones `searchThreads` kept, which hidden threads can use up: the next
   * best hit per thread from `search`, in threads `searchThreads` lists, until `wanted` are
   * visible. `search`'s own scan bounds how many there are.
   */
  const moreMessageHits = Effect.fn("Banneret.scopedSearchMoreMessages")(function* (
    input: { readonly query: string; readonly projectId?: ProjectId | undefined },
    seen: ReadonlySet<ThreadId>,
    wanted: number,
  ) {
    const { matches } = yield* search.search({
      query: input.query,
      limit: Number.MAX_SAFE_INTEGER,
    });
    const pending = matches.filter(
      (match) =>
        !seen.has(match.threadId) &&
        (input.projectId === undefined || match.projectId === input.projectId),
    );
    const found: Array<ThreadSearchHit> = [];
    for (let start = 0; start < pending.length && found.length < wanted;) {
      const batch = pending.slice(start, (start += SEARCH_SHELL_BATCH));
      const visible = yield* searchScope.visibleShells(batch.map((match) => match.threadId));
      for (const match of batch) {
        const shell = visible.get(match.threadId);
        // As `searchThreads` lists them: no archived threads, subagents or side chats.
        if (
          shell === undefined ||
          shell.deletedAt !== null ||
          shell.archivedAt !== null ||
          shell.lineage.relationshipToParent === "subagent" ||
          shell.lineage.sideChat === true
        )
          continue;
        found.push({
          threadId: match.threadId,
          projectId: match.projectId,
          title: shell.title,
          source: match.source,
          snippet: match.snippet,
          messageCreatedAt: match.messageCreatedAt,
        });
      }
    }
    return found.slice(0, wanted);
  });
  return ThreadSearch.of({
    search: Effect.fn("Banneret.scopedSearch")(function* (input) {
      const result = yield* search.search({ ...input, limit: Number.MAX_SAFE_INTEGER });
      const ids = yield* searchScope.visibleIds(result.matches.map((match) => match.threadId));
      const visible = result.matches.filter((match) => ids.has(match.threadId));
      return { ...result, matches: visible.slice(0, input.limit ?? 50) };
    }),
    searchThreads: Effect.fn("Banneret.scopedSearchThreads")(function* (input) {
      const limit = input.limit ?? 50;
      const { matches } = yield* search.searchThreads({ ...input, limit: Number.MAX_SAFE_INTEGER });
      const ids = yield* searchScope.visibleIds(matches.map((match) => match.threadId));
      const visible = matches.filter((match) => ids.has(match.threadId));
      const titles = visible.filter((match) => match.source === "title");
      const kept = visible.filter((match) => match.source !== "title");
      // Message hits fill a fifth of the slots, or every slot titles leave.
      const wanted = Math.max(Math.floor(limit / 5), limit - titles.length) - kept.length;
      // Upstream cut its message hits before this filter, so a hidden hit may hold a visible one's place.
      const crowded = matches.filter((match) => match.source !== "title").length > kept.length;
      const messages =
        crowded && wanted > 0
          ? [
              ...kept,
              ...(yield* moreMessageHits(
                input,
                new Set(matches.map((match) => match.threadId)),
                wanted,
              )),
            ]
          : kept;
      const messageSlots = Math.min(messages.length, Math.floor(limit / 5));
      return { matches: [...titles.slice(0, limit - messageSlots), ...messages].slice(0, limit) };
    }),
    searchOlderSettled: Effect.fn("Banneret.scopedSearchOlderSettled")(function* (input) {
      const threadIds = yield* search.searchOlderSettled(input);
      const ids = yield* searchScope.visibleIds(threadIds);
      return threadIds.filter((id) => ids.has(id));
    }),
  });
};

export const scopedThreads = Layer.effectContext(
  Effect.gen(function* () {
    const [
      threads,
      engine,
      searchScope,
      discoverableItems,
      discoverableUnbound,
      creatorOf,
      canWaitOn,
    ] = yield* makeAgentWorkspaceThreads(
      yield* ThreadManagementService,
      yield* OrchestratorV2,
      yield* ProjectService,
    );
    const search = scopedThreadSearch(yield* ThreadSearch, searchScope);
    return Context.make(ThreadManagementService, threads).pipe(
      Context.add(OrchestratorV2, engine),
      Context.add(ThreadSearch, search),
      Context.add(
        ThreadDiscovery,
        ThreadDiscovery.of({ discoverableItems, discoverableUnbound, creatorOf, canWaitOn }),
      ),
    );
  }),
);

// @effect-diagnostics nodeBuiltinImport:off - a random id names each command.
// Banneret Hub: one workspace per thread group. A group stays upstream's field on each thread; the Hub
// only decides which threads may carry the same one. A machine with no workspace set up is unaffected.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  OrchestratorMcpFailure,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { SqlClient } from "effect/sql/SqlClient";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { LaunchWorkspace } from "./scratchCreation.ts";
import { makeWorkspaceResolver } from "./workspaceThreadListFilter.ts";

const GROUP_STAYS_IN_WORKSPACE = "A thread group stays inside one workspace.";
const NOT_ACROSS_MACHINES =
  "Only threads in the Default workspace can be grouped across machines. The thread stays ungrouped.";

/** Two joins of one new group must not both see it empty. */
const joins = Semaphore.makeUnsafe(1);

type Member = { readonly id: ThreadId; readonly projectId: ProjectId };

const callerScope = Effect.serviceOption(McpInvocationContext).pipe(
  Effect.map(Option.getOrUndefined),
);

/** A linked machine's own call. It has no workspace on this machine. */
const isLink = (caller: McpInvocationScope | undefined) =>
  caller !== undefined && caller.thread === undefined && caller.client?.linked === true;

/** Runs `effect` as the Hub itself, so a thread that just left the caller's reach is still read. */
const asHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.updateContext(
      (context: Context.Context<R>) =>
        Context.omit(McpInvocationContext)(context) as Context.Context<R>,
    ),
  );

/** The rule over the given thread and project reads. */
export const makeThreadGroupsFor = Effect.fnUntraced(function* (
  threads: Pick<ThreadManagementService["Service"], "getThreadShell" | "dispatch">,
  projects: Pick<ProjectService["Service"], "listShells">,
) {
  const resolve = yield* makeWorkspaceResolver;
  const folders = yield* ManagedProjectFolders;
  const environment = Option.getOrUndefined(yield* Effect.serviceOption(ServerEnvironment));
  // Looked up only when a group is involved. Without it nothing can be checked, which refuses.
  const database = yield* Effect.serviceOption(SqlClient);

  const here = Effect.gen(function* () {
    if (environment) return yield* environment.getEnvironmentId;
    return yield* Effect.fromNullishOr((yield* callerScope)?.environmentId);
  });

  const isScratch = Effect.fnUntraced(function* (projectId: ProjectId) {
    if (yield* folders.isScratchProject(projectId)) return true;
    return (yield* projects.listShells()).some(
      (project) => project.id === projectId && project.legacyScratch === true,
    );
  });

  /** Each thread's workspace: its id, "personal", or null when unknown. Undefined when none is set up. */
  const workspacesOf = Effect.fn("Banneret.threadGroupWorkspaces")(function* (
    list: ReadonlyArray<Member>,
  ) {
    const workspaceOf = yield* resolve(projects, yield* here, list, {
      requireKnownIdentity: true,
      confirmRepositoryAbsence: true,
    });
    return (
      workspaceOf &&
      list.map((thread) => {
        const workspace = workspaceOf(thread);
        return workspace === undefined ? null : (workspace?.id ?? "personal");
      })
    );
  });

  /** Whether every other thread of the group is in `workspace`. */
  const holds = Effect.fn("Banneret.threadGroupHolds")(function* (
    workspace: string | null,
    threadId: ThreadId,
    groupId: string,
  ) {
    if (workspace === null) return false;
    const sql = yield* Effect.fromNullishOr(Option.getOrUndefined(database));
    const others = yield* sql<Member>`
      SELECT thread_id AS "id", project_id AS "projectId"
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND thread_id <> ${threadId}
        AND json_extract(payload_json, '$.group.id') = ${groupId}
    `;
    if (others.length === 0) return true;
    return (yield* workspacesOf(others))?.every((other) => other === workspace) ?? true;
  });

  /** Whether an existing thread may carry the group. A failed read refuses. */
  const mayCarry = Effect.fn("Banneret.threadGroupMayCarry")(
    function* (thread: Member, groupId: string) {
      const own = yield* workspacesOf([thread]);
      if (own === undefined) return true;
      // A linked machine cannot say which workspace the group is in over there.
      if (isLink(yield* callerScope) && own[0] !== "personal") return false;
      return yield* holds(own[0] ?? null, thread.id, groupId);
    },
    Effect.orElseSucceed(() => false),
  );

  /**
   * Whether a thread about to be created may start in the group. A No project thread has no owner
   * on record yet, so it takes `workspace`, or the one its launch names.
   */
  const mayStart = Effect.fn("Banneret.threadGroupMayStart")(
    function* (thread: Member, groupId: string, workspace?: string) {
      const own = yield* workspacesOf([thread]);
      if (own === undefined) return true;
      const landing =
        workspace ??
        ((yield* isScratch(thread.projectId))
          ? ((yield* LaunchWorkspace) ?? "personal")
          : (own[0] ?? null));
      return yield* holds(landing, thread.id, groupId);
    },
    Effect.orElseSucceed(() => false),
  );

  /** Takes a thread out of a group that other workspaces hold, as after a move. */
  const leaveForeignGroup = (threadId: ThreadId) =>
    asHub(
      Effect.gen(function* () {
        const shell = yield* threads.getThreadShell(threadId);
        if (!shell?.group || (yield* mayCarry(shell, shell.group.id))) return;
        yield* threads.dispatch({
          type: "thread.group.set",
          commandId: CommandId.make(`banneret-group-leave:${NodeCrypto.randomUUID()}`),
          threadId,
          group: null,
        });
      }),
    ).pipe(Effect.ignoreCause({ log: true }));

  /** Applies the rule to a command on its way to the orchestrator. */
  const guard = <C extends OrchestrationV2ServerCommand, A, E, R>(
    command: C,
    dispatch: (command: C) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | OrchestratorDispatchError, R> => {
    const incoming: OrchestrationV2ServerCommand = command;
    if (incoming.type === "thread.group.set" && incoming.group !== null) {
      const { commandId, type, threadId, group } = incoming;
      return joins.withPermits(1)(
        Effect.gen(function* () {
          const shell = yield* threads
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));
          // A new name for the thread's own group widens nothing.
          if (shell && shell.group?.id !== group.id && !(yield* mayCarry(shell, group.id)))
            return yield* new OrchestratorDispatchError({
              commandId,
              commandType: type,
              cause: GROUP_STAYS_IN_WORKSPACE,
            });
          return yield* dispatch(command);
        }),
      );
    }
    if (incoming.type === "thread.create" && incoming.group !== undefined) {
      const { group, ...ungrouped } = incoming;
      return joins.withPermits(1)(
        Effect.flatMap(
          mayStart({ id: incoming.threadId, projectId: incoming.projectId }, group.id),
          (fits) => dispatch(fits ? command : (ungrouped as unknown as C)),
        ),
      );
    }
    if (
      incoming.type === "thread.workspace.move" ||
      incoming.type === "thread.project.adopt-folder"
    )
      return dispatch(command).pipe(Effect.tap(() => leaveForeignGroup(incoming.threadId)));
    return dispatch(command);
  };

  /** `shells` without the groups of threads outside the caller's workspace. */
  const hideForeignGroups = <T extends OrchestrationV2ThreadShell>(
    caller: McpInvocationScope,
    shells: ReadonlyArray<T>,
  ): Effect.Effect<ReadonlyArray<T>> => {
    const grouped = shells.filter((shell) => shell.group);
    if (grouped.length === 0) return Effect.succeed(shells);
    return asHub(
      Effect.gen(function* () {
        const own = caller.thread
          ? yield* threads.getThreadShell(caller.thread.threadId)
          : undefined;
        const workspaces = yield* workspacesOf(own ? [...grouped, own] : grouped);
        if (workspaces === undefined) return shells;
        // A link or an outside client has no workspace here: it sees Default groups only.
        const mine = own ? workspaces[grouped.length] : "personal";
        const shown = new Set(
          grouped.filter((_, index) => mine !== null && workspaces[index] === mine),
        );
        return shells.map((shell) =>
          shell.group && !shown.has(shell) ? { ...shell, group: null } : shell,
        );
      }),
    ).pipe(Effect.orElseSucceed(() => shells.map((shell) => ({ ...shell, group: null }))));
  };

  return { guard, mayStart, leaveForeignGroup, hideForeignGroups, workspacesOf };
});

export const makeThreadGroups = Effect.gen(function* () {
  return yield* makeThreadGroupsFor(yield* ThreadManagementService, yield* ProjectService);
});

export const leaveForeignGroup = (threadId: ThreadId) =>
  Effect.flatMap(makeThreadGroups, (groups) => groups.leaveForeignGroup(threadId));

/**
 * An agent grouping a thread on a linked machine sends the group's name there, and neither machine
 * can compare the two workspaces. So only the Default workspace's agents do it.
 */
export const groupForwarding = Layer.effectContext(
  Effect.gen(function* () {
    const inner = yield* Effect.serviceOption(PeerForwarding);
    // A server without linked machines has nothing to forward.
    if (Option.isNone(inner)) return Context.empty() as Context.Context<PeerForwarding>;
    const forwarding = inner.value;
    const threads = yield* ThreadManagementService;
    const groups = yield* makeThreadGroups;
    const outsideDefault = Effect.fn("Banneret.threadOutsideDefault")(
      function* (threadId: ThreadId) {
        const shell = yield* threads.getThreadShell(threadId);
        if (!shell) return true;
        const workspaces = yield* groups.workspacesOf([shell]);
        return workspaces !== undefined && workspaces[0] !== "personal";
      },
      Effect.orElseSucceed(() => true),
    );
    const call = ((scope, tool, environmentId, params) => {
      const send = forwarding.call(scope, tool, environmentId, params);
      if (
        tool.name !== ThreadToolkit.tools.t3_thread_group.name ||
        (params as { readonly action?: string }).action !== "group" ||
        scope.thread === undefined
      )
        return send;
      return Effect.flatMap(outsideDefault(scope.thread.threadId), (outside) =>
        outside
          ? Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message: NOT_ACROSS_MACHINES,
              }),
            )
          : send,
      );
    }) as PeerForwarding["Service"]["call"];
    return Context.make(PeerForwarding, PeerForwarding.of({ ...forwarding, call }));
  }),
);

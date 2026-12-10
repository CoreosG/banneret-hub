import {
  OrchestratorMcpFailure,
  type OrchestratorSelection,
  type ThreadId,
  type ThreadMoveInput,
} from "@t3tools/contracts";
import { isLinkedThread } from "../linkedThread.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { featureEnabled } from "../Features.ts";
import { selection, threadDesignation } from "../Orchestrator.ts";
import { readScratchWorkspaceId } from "../ScratchOwnership.ts";
import { loadScopes, PERSONAL_KEY, type DesignationScope } from "../OrchestratorScope.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as ThreadMove from "../ThreadMove.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { resolveWorkspacePolicy, toolAsksFirst } from "../workspacePolicy.ts";
import { wasConfirmedDevice } from "../personSession.ts";
import { movesAtTurnEnd } from "./threadTools.ts";
import { TurnEndMoves } from "./turnEndMoves.ts";
import { makeWorkspaceThreadListFilter } from "../workspaceThreadListFilter.ts";

import { SensitiveCallApproval } from "../sensitiveActions.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const isFailure = Schema.is(OrchestratorMcpFailure);
export const reason = (error: unknown) =>
  isFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error instanceof Error ? error.message : String(error),
      });

/** A linked, delegated-by-link or guest-shared thread acts for its original owner. */
export const someoneElses = Effect.fn("BanneretAgents.someoneElses")(function* (id: ThreadId) {
  const { thread } = yield* (yield* OrchestratorV2).getThreadRecords(id, []);
  return !!(isLinkedThread(thread) || thread.delegatedFrom || thread.guestShare);
});

/** A confirmed incoming link establishes ownership of its threads, independently of caller authority. */
export const isForeignOrganizationTarget = Effect.fn("BanneretAgents.foreignTarget")(function* (
  id: ThreadId,
  pairedSession?: string,
) {
  const { thread } = yield* (yield* OrchestratorV2).getThreadRecords(id, []);
  if (thread.guestShare || thread.delegatedFrom) return true;
  if (pairedSession !== undefined) return thread.linkOrigin?.sessionId !== pairedSession;
  return (
    !!thread.linkOrigin &&
    isLinkedThread(thread) &&
    (yield* resolveWorkspacePolicy("deviceConfirmation", {
      threadId: id,
      projectId: thread.projectId,
      sessionId: thread.linkOrigin.sessionId,
    })) &&
    !(yield* wasConfirmedDevice(thread.linkOrigin.sessionId))
  );
});

/** A linked or shared thread acts for someone else's session, not for this machine's person. */
export const assertOwnCaller = Effect.fn("BanneretAgents.assertOwnCaller")(function* (
  caller: ThreadId,
) {
  if (yield* someoneElses(caller))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "A linked or shared thread cannot move threads or set orchestrators.",
    });
});

/**
 * The one workspace an agent may act in: the workspace of its thread's project; for a No project
 * thread, the workspace it is main orchestrator of, else Personal. A project that belongs to no
 * workspace (a named Solo one) gives none.
 */
export const ownScope = Effect.fn("BanneretAgents.ownScope")(function* (caller: ThreadId) {
  const thread = yield* (yield* ThreadManagementService).getThreadShell(caller);
  if (!thread) return undefined;
  const scopes = yield* loadScopes();
  if (!(yield* (yield* ManagedProjectFolders).isScratchProject(thread.projectId))) {
    const project = (yield* (yield* ProjectService).listShells()).find(
      (candidate) => candidate.id === thread.projectId,
    );
    return project && scopes.find((scope) => scope.contains(project));
  }
  const owner = (yield* readScratchWorkspaceId(caller)) ?? PERSONAL_KEY;
  return scopes.find((scope) => scope.key === owner);
});

const outside = (scope: DesignationScope | undefined) =>
  invalid(
    scope === undefined
      ? "This thread belongs to no workspace, so it can only use No project."
      : `Agents work in their own workspace (${scope.name}) and No project only.`,
  );

export const moveHandler = Effect.fn("BanneretAgents.moveHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "plan" | "move" | "copy";
    readonly projectId: ThreadMoveInput["projectId"];
    readonly threadId?: ThreadId | undefined;
  },
  /** False when the move kept for the turn's end runs: the turn has ended, so it moves now. */
  keepForTurnEnd = true,
) {
  yield* assertOwnCaller(caller);
  const move = { threadId: input.threadId ?? caller, projectId: input.projectId };
  const threads = yield* ThreadManagementService;
  const thread = yield* threads.getThreadShell(move.threadId);
  const notFound = () =>
    new OrchestratorMcpFailure({ code: "thread_not_found", message: "The thread was not found." });
  if (!thread) return yield* notFound();
  if (move.threadId !== caller) {
    if (yield* isForeignOrganizationTarget(move.threadId))
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This thread belongs to a shared or unconfirmed link, so an agent cannot move it.",
      });
    const filter = yield* makeWorkspaceThreadListFilter;
    const projects = yield* ProjectService;
    const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
    const source = yield* threads.getThreadShell(caller);
    if ((yield* filter(projects, environment, source, [thread])).length === 0)
      return yield* notFound();
  }
  if (move.projectId !== null) {
    const target = (yield* (yield* ProjectService).listShells()).find(
      (candidate) => candidate.id === move.projectId,
    );
    if (target && !(yield* (yield* ManagedProjectFolders).isScratchProject(target.id))) {
      const scope = yield* ownScope(caller);
      if (!scope?.contains(target)) return yield* outside(scope);
    }
  }
  // Planning reads only, so a turn in progress (the caller's own, too) does not refuse it.
  if (input.action === "plan")
    return yield* ThreadMove.plan(move, undefined, undefined, undefined, true);
  const turnEnd = yield* Effect.serviceOption(TurnEndMoves);
  if (
    keepForTurnEnd &&
    input.action === "move" &&
    move.threadId === caller &&
    thread.activeRunId &&
    Option.isSome(turnEnd) &&
    (yield* ThreadMove.plan(move, undefined, undefined, thread.activeRunId)).mode === "move"
  ) {
    // The calling turn is this thread's unfinished work, so the move waits for it to end.
    yield* turnEnd.value.keep(caller, thread.activeRunId, { ...input });
    return { threadId: move.threadId, status: movesAtTurnEnd } as const;
  }
  if (input.action === "move") return yield* ThreadMove.move(move);
  return yield* ThreadMove.copy(move, "agent");
});

type Set = Extract<OrchestratorSelection, { action: "set" }>;

/** Only the person's click on the offer card designates a project orchestrator (R36), whatever the agent's tool access. */
export const agentDesignationRefusal = (input: {
  readonly action: string;
  readonly projectId?: unknown;
}) =>
  input.action === "set" && input.projectId
    ? "Only your person designates a project orchestrator. Raise an offer with banneret_project_orchestrator."
    : undefined;

export const orchestratorHandler = Effect.fn("BanneretAgents.orchestratorHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "get" | "set" | "clear" | "create";
    /** The workspace's id (`personal`, or a company workspace's id). Omitted: the caller's own. */
    readonly workspace?: string | undefined;
    readonly projectId?: Set["projectId"];
    readonly threadId?: ThreadId | undefined;
    readonly replace?: "keep" | undefined;
    readonly moveIn?: boolean | undefined;
  },
) {
  if (input.action !== "get") yield* assertOwnCaller(caller);
  const scope = yield* ownScope(caller);
  if (!scope || (input.workspace !== undefined && input.workspace.trim() !== scope.key))
    return yield* outside(scope);
  if (!(yield* featureEnabled("orchestrators", scope.relayOrigin)))
    return yield* new OrchestratorMcpFailure({
      code: "feature_unavailable",
      message: "Orchestrators are off in this workspace.",
    });
  const base = scope.relayOrigin === undefined ? {} : { relayOrigin: scope.relayOrigin };
  const target = input.threadId ?? caller;
  const slot = input.projectId ? { projectId: input.projectId } : {};
  if (input.action === "get") {
    const { thread } = yield* (yield* OrchestratorV2).getThreadRecords(caller, []);
    if (isLinkedThread(thread) || thread.delegatedFrom || thread.guestShare)
      return yield* threadDesignation(scope, caller, thread.projectId);
    const designations = yield* selection({ ...base, action: "get" });
    if (designations.main !== null || designations.mainOffline) return designations;
    const remote = designations.elsewhere?.find((role) => role.role === "main");
    if (!remote) return designations;
    const { choice: _localChoice, ...view } = designations;
    return { ...view, main: remote.threadId, mainEnvironmentId: remote.environmentId };
  }
  // A person who said they don't want one is not asked again by an agent: only their own row sets it up.
  const declined = Effect.fn("BanneretAgents.declined")(function* () {
    if ((yield* selection({ ...base, action: "get" })).choice === "declined")
      return yield* invalid(
        "They said they don't want one; they can set one up from the Set up orchestrator row.",
      );
  });
  const card = yield* SensitiveCallApproval;
  const refused =
    card?.name !== "banneret_orchestrator" &&
    (yield* toolAsksFirst(
      { tool: "banneret_orchestrator" },
      { workspaceId: scope.key, threadId: target, ...slot },
    ))
      ? agentDesignationRefusal(input)
      : undefined;
  if (refused !== undefined) return yield* invalid(refused);
  if (input.action === "create") {
    yield* declined();
    return yield* selection(
      { ...base, action: "create", ...(input.replace ? { replace: input.replace } : {}) },
      "agent",
    );
  }
  if (input.action === "clear") {
    return yield* selection(
      { ...base, ...slot, action: "set", threadId: null },
      "agent",
      undefined,
      target,
    );
  }
  if (!(yield* (yield* ThreadManagementService).getThreadShell(target)))
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The thread was not found.",
    });
  if (!input.projectId) yield* declined();
  return yield* selection(
    {
      ...base,
      ...slot,
      action: "set",
      threadId: target,
      ...(input.replace ? { replace: input.replace } : {}),
      ...(input.moveIn ? { moveIn: true } : {}),
    },
    "agent",
  );
});

/**
 * The usage switch for the caller's own workspace. A linked or shared thread cannot use it; the
 * tool call itself goes through the same approval card as the other orchestrator tools.
 */
export const usageSwitchHandler = Effect.fn("BanneretAgents.usageSwitchHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "preview" | "switch" | "undo";
    readonly accountKey?: string | undefined;
  },
) {
  yield* assertOwnCaller(caller);
  const scope = yield* ownScope(caller);
  if (!scope) return yield* outside(scope);
  const guard = yield* UsageGuard;
  const refused = (error: { readonly message: string }) => invalid(error.message);
  const found = yield* guard
    .previewSwitch(scope.key, input.accountKey)
    .pipe(Effect.mapError(refused));
  const base = { accountKey: found.accountKey };
  if (input.action === "preview") return { ...base, status: found.status, preview: found.preview };
  const act = (action: "approve" | "undo") =>
    guard
      .act({
        accountKey: found.accountKey,
        workspaceId: scope.key,
        action,
        threadId: caller,
        ...(action === "approve" && found.recordedPreviewId
          ? { previewId: found.recordedPreviewId }
          : {}),
      })
      .pipe(Effect.mapError(refused));
  if (input.action === "undo") {
    yield* act("undo");
    return { ...base, status: "undone" as const };
  }
  yield* act("approve");
  return { ...base, status: "applied" as const };
});

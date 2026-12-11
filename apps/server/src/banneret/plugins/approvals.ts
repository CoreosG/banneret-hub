import {
  policyTargetOf,
  resolveWorkspacePolicy,
  toolAsksFirst,
  workspacePolicyChanges,
  workspacePolicyFor,
  type WorkspacePolicyTarget,
} from "../workspacePolicy.ts";
import { ConfirmedMainChange, mainOrchestratorRequestRequired } from "../OrchestratorState.ts";
import { mainChangeAction } from "../usageGuard/toolGate.ts";
import { usesOwnerAnswerPolicy } from "../chat/turnPolicy.ts";
import { isLinkedThread } from "../linkedThread.ts";
import { LocalSecretPolicy } from "../safety/localSecretPolicy.ts";
import { approvalSecrets } from "../safety/approvalSecrets.ts";
import { unavailableMessage } from "../Features.ts";
import { pluginToolAvailable } from "./features.ts";
import { memoryEnabled, isPluginMemoryTool } from "../memory/settings.ts";
import { activeRun, answeringAsk } from "../chat/AnswerTurn.ts";
import { isRecipeRunThread } from "../chat/LaneWake.ts";
import * as NodeSqlite from "node:sqlite";
import {
  EnvironmentId,
  LinkedMoveRolePlan,
  ThreadMovePlan,
  OrchestratorMcpFailure,
  RunId,
  TaskLeaseError,
  ThreadId,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, type McpServer } from "effect/ai";
import { forward, type StoredTransport } from "./transport.ts";
import { rpcResponse } from "./catalog.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "../deviceConfirmationRefusal.ts";
import { namedPlaces } from "../deviceGate.ts";
import { wasConfirmedDevice } from "../personSession.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PreviewAgentActivity } from "../../preview/PreviewAgentActivity.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import {
  approvalStore,
  type Approval,
  type Choice,
  type HeldCallCapReached,
  isHeldCallCapReached,
} from "./approvalStore.ts";
import { classify, levelFor, pluginSource, toolkitSource } from "./levels.ts";
import { threadWorkspace } from "./workspace.ts";
import {
  callSetting,
  companyRefusal,
  offMessage,
  personTurnRevision,
  registerBuiltinTool,
  safeguardedTool,
} from "./threadSettings.ts";
import { pluginsForThread } from "./session.ts";
import { withMemoryOption } from "../memory/creationOption.ts";
import { withLocalThreadCliCall } from "../localThreadCli.ts";
import { withPeerThreadCall } from "../peerThreadCall.ts";
import { contractName, isPersonTool, offeredToThread } from "../sources/filters.ts";
import { applyCredential, sendAsPerson, sourceAccess } from "../sources/tokens.ts";
import { followClaim } from "../sources/taskLink.ts";
import {
  isOrchestratorRead,
  isOrchestratorSet,
  isReadAction,
  orchestratorCallAccess,
  orchestratorSetTimeout,
  orchestratorSetTimeoutMessage,
  orchestratorReadTimeout,
  orchestratorReadTimeoutMessage,
} from "../agents/threadTools.ts";
import { withThreadLeaseLock } from "../lease/ThreadLeaseOwnership.ts";
import { callTaskWrite } from "../sources/providerLeases.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";

import {
  remoteEnvironment,
  SensitiveCallApproval,
  approvalMatches,
  dispatchKind,
  knownDispatch,
  payloadHash,
  sensitiveApprovalRequired,
} from "../sensitiveActions.ts";

import {
  approvalTimeoutMessage,
  makeSensitiveCompletion,
  registerSensitiveCards,
  requestSensitiveDispatch,
  type SensitiveCard,
} from "../sensitiveCards.ts";

import {
  ApprovedLinkedMovePlan,
  destinationKeyParts,
  linkedMoveRolesChanged,
  LinkedWriteApprovalGuard,
} from "../linkedRoleApproval.ts";

const isApprovalError = Schema.is(McpSchema.InvalidParams);
const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const isToolResult = Schema.is(McpSchema.CallToolResult);
const isMovePlan = Schema.is(ThreadMovePlan);
const isLinkedMoveRolePlan = Schema.is(LinkedMoveRolePlan);
const decodeFailureMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Schema.Literal(linkedMoveRolesChanged) })),
);
const moveNeedsNewApproval = (result: unknown) =>
  isToolResult(result) &&
  result.isError === true &&
  result.content.some(
    (part) =>
      part.type === "text" &&
      (part.text === linkedMoveRolesChanged || Option.isSome(decodeFailureMessage(part.text))),
  );
const ruleBlockedBy = new Set(["lock", "unavailable"]);
const error = (message: string) => new McpSchema.InvalidParams({ message });
const resultError = (text: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text }] });
const decodeToolFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
);
const toolFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content.find((part) => part.type === "text")?.text;
  if (!text) return "The call returned an error without a reason.";
  return Option.match(decodeToolFailure(text), {
    onSome: (failure) => failure.message,
    onNone: () => text,
  });
};
const replay = Context.Reference<string | undefined>("banneret/ApprovedReplay", {
  defaultValue: () => undefined,
});
const clientInfo = { name: "Banneret Hub", version: "1" };
const client = McpSchema.McpServerClient.of({
  clientId: 0,
  clientInfo,
  clientCapabilities: {},
  protocolVersion: "2025-06-18",
  initializePayload: { clientInfo, capabilities: {}, protocolVersion: "2025-06-18" },
  getClient: Effect.die("Approval replay does not accept client input."),
});
const json = Schema.fromJsonString(Schema.Unknown);
const encode = Schema.encodeEffect(json);
const decodeArgs = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeWire = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
      method: Schema.Literal("tools/call"),
      params: Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) }),
    }),
  ),
);
const decodeToolResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult);
const decode = Schema.decodeEffect(json);
interface CallContext {
  caller: McpInvocationScope;
  transport?: StoredTransport;
  authorityRevision?: number;
  /** A tool that only reads, held because the role lists it: it needs no write access. */
  reads?: true;
}
/** Whose safeguards a call falls under: the calling thread's, else those of what it names. */
const callerTarget = (
  scope: McpInvocationScope | undefined,
  args: unknown,
): WorkspacePolicyTarget => ({
  ...(scope?.thread ? { threadId: scope.thread.threadId } : policyTargetOf(args)),
  ...(scope && { environmentId: scope.environmentId }),
  ...(scope?.client && { sessionId: scope.client.sessionId }),
});
interface Machine {
  answering: (thread: ThreadId) => Effect.Effect<boolean, McpSchema.InvalidParams>;
  /** Whether the person confirmed the device behind a linked machine's session. */
  confirmedDevice: (sessionId: string) => Effect.Effect<boolean>;
  /** What to tell the agent when the company refuses a built-in tool in this thread. */
  refusal: (thread: ThreadId, name: string) => Effect.Effect<string | undefined>;
  updates: Stream.Stream<number>;
  submit: (
    scope: McpInvocationScope,
    source: string,
    name: string,
    args: unknown,
    sensitive: boolean,
    transport?: StoredTransport,
    reads?: boolean,
  ) => Effect.Effect<McpSchema.CallToolResult, McpSchema.InvalidParams>;
  target: (id: string) => Effect.Effect<WorkspacePolicyTarget | undefined>;
  /** A card that waits for a person even where no safeguard is on. */
  alwaysAsks: (id: string) => boolean;
  list: (threadId?: string) => Effect.Effect<Approval[], McpSchema.InvalidParams>;
  awaitOutcome: (row: Approval) => Effect.Effect<Approval, McpSchema.InvalidParams>;
  decide: (
    id: string,
    choice: Choice,
    actor: string,
    reason: string,
  ) => Effect.Effect<Approval, McpSchema.InvalidParams>;
}
const machines = new Map<string, Machine>();
/** What a hold yields: the call, or the reason a thread already holds too many. Other failures stay failures. */
const holdOrRefuse = (hold: () => Approval): Approval | HeldCallCapReached => {
  try {
    return hold();
  } catch (cause) {
    if (isHeldCallCapReached(cause)) return cause;
    throw cause;
  }
};

export const approvalMachine = (id: EnvironmentId) =>
  Effect.fromNullishOr(machines.get(id)).pipe(
    Effect.mapError(() => error("The approval service is unavailable.")),
  );

type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];

/** A turn that answers another agent's question is not the person's, so it moves nothing. */
const refusedInAnswers =
  (handle: Registration["handle"], refusal: string): Registration["handle"] =>
  (args) =>
    Effect.gen(function* () {
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      if (!scope?.thread) return yield* error("A Hub thread is required.");
      const machine = machines.get(scope.environmentId);
      if (machine && (yield* machine.answering(scope.thread.threadId))) return resultError(refusal);
      return yield* handle(args);
    });
const moveOutsideAnswers = (handle: Registration["handle"]) =>
  refusedInAnswers(handle, "A thread cannot be moved while answering another agent's question.");
const guardedTools = new Set<string>();
export function holdWrite(registration: Registration): Registration["handle"] {
  const options = withPeerThreadCall(withLocalThreadCliCall(withMemoryOption(registration)));
  const tool = options.tool;
  if (tool.name === peerPrepareTool || dispatchKind("peer", tool.name, {}) === "attested")
    return options.handle;
  guardedTools.add(tool.name);
  if (dispatchKind("mcp", tool.name, {}) === "read") return options.handle;
  const move = tool.name === "banneret_thread_move";
  const handle = move ? moveOutsideAnswers(options.handle) : options.handle;
  // An open item only leaves a note for the person on this machine, so it needs no card. A turn that answers
  // another agent's question is not the person's, so it gets no access to the person's items.
  if (tool.name === "banneret_open_item")
    return refusedInAnswers(
      options.handle,
      "Open items are not available while answering another agent's question.",
    );
  // An offer only leaves a card; the person's click is the approval, and its own rules check the caller.
  if (tool.name === "banneret_project_orchestrator")
    return refusedInAnswers(
      options.handle,
      "Project orchestrator offers are not available while answering another agent's question.",
    );
  const normallyHeld = tool.name.startsWith("banneret_") && classify(tool) !== "read";
  if (normallyHeld) registerBuiltinTool(tool.name);
  return (args) => {
    if (isOrchestratorRead(tool.name, args))
      return Effect.flatMap(orchestratorCallAccess, (check) =>
        Effect.flatMap(check, (allowed) =>
          allowed ? options.handle(args) : Effect.fail(error("A Hub thread is required.")),
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: orchestratorReadTimeout,
          orElse: () => Effect.succeed(resultError(orchestratorReadTimeoutMessage)),
        }),
      );
    if (isReadAction(tool.name, args)) return handle(args);
    const hold = Effect.gen(function* () {
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      const target = callerTarget(scope, args);
      const listed = yield* toolAsksFirst({ tool: tool.name }, target);
      const remote =
        scope !== undefined && remoteEnvironment(args, scope.environmentId) !== undefined;
      let approvedArgs = args;
      if (
        move &&
        typeof args === "object" &&
        args !== null &&
        "action" in args &&
        args.action === "move"
      ) {
        const response = yield* handle({ ...args, action: "plan" });
        if (!isToolResult(response) || response.isError) return response;
        const plan = response.structuredContent;
        if (remote) {
          if (!isMovePlan(plan)) return resultError("The destination did not return a move plan.");
          if (plan.mode !== "move")
            return resultError(plan.reason ?? "This thread cannot move. Check the move plan.");
          if (!plan.rolePlan)
            return resultError("The destination did not identify the thread's orchestrator roles.");
          approvedArgs = { ...args, rolePlan: plan.rolePlan };
        }
      }
      if (remote && mainChangeAction(tool.name, args))
        return resultError(
          "Choose a project. Only a person can change the destination's main orchestrator.",
        );
      if (
        !normallyHeld &&
        !listed &&
        (!scope?.thread ||
          !(yield* (
            machines.get(scope.environmentId)?.answering(scope.thread.threadId) ??
            Effect.succeed(false)
          )))
      )
        return yield* options.handle(args);
      if (scope && !scope.thread && listed && scope.client) {
        const session = scope.client.sessionId;
        const snapshot = structuredClone(args) as Readonly<Record<string, unknown>>;
        const targetEnvironment = remoteEnvironment(snapshot, scope.environmentId);
        const outcome = yield* makeSensitiveCompletion;
        return yield* Effect.gen(function* () {
          const approved = yield* requestSensitiveDispatch(scope.environmentId, {
            surface: "mcp",
            name: tool.name,
            title: `Agent · ${tool.name}`,
            policyTarget: target,
            target: {
              session,
              arguments: snapshot,
              ...(targetEnvironment === undefined ? {} : { environmentId: targetEnvironment }),
            },
            completion: outcome.completion,
          }).pipe(Effect.mapError((failure) => error(failure.message)));
          if (!approved) return yield* error(sensitiveApprovalRequired);
          return yield* handle(snapshot).pipe(
            Effect.provideService(SensitiveCallApproval, {
              name: tool.name,
              args: snapshot,
              payloadHash: payloadHash(snapshot),
            }),
          );
        }).pipe(
          outcome.observe((result: unknown) =>
            isToolResult(result) && result.isError ? toolFailure(result) : null,
          ),
        );
      }
      if (!scope?.thread) return yield* error("A Hub thread is required.");
      return yield* (yield* approvalMachine(scope.environmentId)).submit(
        scope,
        toolkitSource,
        tool.name,
        approvedArgs,
        classify(tool) === "sensitive",
      );
    });
    const call = Effect.gen(function* () {
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      const approvals = (yield* workspacePolicyFor(callerTarget(scope, args)))?.approvals;
      if (!approvals) {
        if (scope?.client?.linked && scope.client.access === "read-only")
          return yield* error("This link is read only.");
        const machine = scope && machines.get(scope.environmentId);
        const refusal =
          scope?.thread && machine
            ? yield* machine.refusal(scope.thread.threadId, tool.name)
            : undefined;
        if (refusal) return resultError(refusal);
        return yield* handle(args).pipe(Effect.provideService(replay, undefined));
      }
      if ((yield* replay) === tool.name) {
        if (
          approvals.asksFirst({ tool: tool.name }) &&
          !approvalMatches(yield* SensitiveCallApproval, tool.name, args)
        )
          return yield* error(sensitiveApprovalRequired);
        return yield* handle(args).pipe(Effect.provideService(replay, undefined));
      }
      // Re-plan only for the original caller. Each retry waits for a new card.
      return yield* move ? hold.pipe(Effect.repeat({ while: moveNeedsNewApproval })) : hold;
    });
    if (!isOrchestratorSet(tool.name, args)) return call;
    return Effect.gen(function* () {
      const access = yield* (yield* orchestratorCallAccess).pipe(
        Effect.timeoutOption(orchestratorSetTimeout),
      );
      if (Option.isNone(access)) return resultError(orchestratorSetTimeoutMessage);
      if (!access.value) return yield* error("A Hub thread is required.");
      return yield* call;
    });
  };
}

/** Whether anything the call names, each id of a batch included, is in a workspace that asks. */
export const anyPlaceAsks = Effect.fnUntraced(function* (
  args: unknown,
  environmentId: EnvironmentId,
) {
  const places = namedPlaces(args).filter((place) => place.folder === undefined);
  // Naming nothing could mean any workspace.
  const found = yield* Effect.findFirst(places.length === 0 ? [{}] : places, (place) =>
    resolveWorkspacePolicy("deviceConfirmation", { ...place, environmentId }),
  );
  return Option.isSome(found);
});

/** A registration that bypasses the toolkit adapter gets no sensitive dispatch. */
export const sensitiveMcpDispatch = (server: typeof McpServer) =>
  server.middleware(
    (effect, { method, target: name, payload, headers }) => {
      if (method !== "tools/call" || typeof payload !== "object" || payload === null) return effect;
      if (!knownDispatch("mcp", name)) return Effect.fail(error(sensitiveApprovalRequired));
      const args =
        "arguments" in payload &&
        typeof payload.arguments === "object" &&
        payload.arguments !== null
          ? (payload.arguments as Readonly<Record<string, unknown>>)
          : {};
      return Effect.gen(function* () {
        const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
        if (name === peerPrepareTool) return yield* effect;
        const peerKind = dispatchKind("peer", name, args);
        if (scope?.client?.linked && peerKind === "attested") return yield* effect;
        // A linked machine reaches a workspace that asks for device confirmation only once confirmed.
        if (
          scope?.client?.linked &&
          (yield* anyPlaceAsks(args, scope.environmentId)) &&
          !(yield* (
            machines.get(scope.environmentId)?.confirmedDevice(scope.client.sessionId) ??
            Effect.succeed(false)
          ))
        )
          return yield* error(deviceConfirmationRefusal(yield* localMachineLabel).message);
        if (scope?.client?.linked && peerKind === "safe") {
          if (scope.client.access === "read-only") return yield* error("This link is read only.");
          return yield* effect;
        }
        if (scope?.client?.linked && peerKind !== "read") {
          if (scope.client.access === "read-only") return yield* error("This link is read only.");
          if (!knownDispatch("peer", name)) return yield* error(sensitiveApprovalRequired);
          if (
            !(yield* toolAsksFirst(
              { tool: name },
              {
                ...policyTargetOf(args),
                environmentId: scope.environmentId,
                sessionId: scope.client.sessionId,
              },
            ))
          )
            return yield* effect;
          if (headers[peerApprovalHeader] === undefined) return yield* error(peerApprovalNeeded);
          yield* admitPeerWrite(
            scope.environmentId,
            scope.client,
            name,
            args,
            headers[peerApprovalHeader],
          );
          return yield* effect.pipe(
            Effect.provideService(replay, name),
            Effect.provideService(SensitiveCallApproval, {
              name,
              args,
              payloadHash: payloadHash(args),
            }),
          );
        }
        if (
          !guardedTools.has(name) &&
          (yield* toolAsksFirst({ tool: name }, callerTarget(scope, args)))
        )
          return yield* error(sensitiveApprovalRequired);
        return yield* effect;
      });
    },
    { global: true },
  );

export const approvalLifecycle = (mcp: typeof McpServer.McpServer) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const machineScope = yield* Effect.scope;
      const env = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
      const threads = yield* ThreadManagementService;
      const activity = yield* PreviewAgentActivity;
      const server = yield* mcp;
      const threadIssues = yield* Effect.serviceOption(ThreadIssueService);
      const path = yield* Path.Path;
      const dir = path.dirname(yield* workspacesFilePath);
      yield* (yield* FileSystem.FileSystem).makeDirectory(dir, { recursive: true });
      const file = path.join(dir, "approvals.sqlite");
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.scoped(fs.open(file, { flag: "a", mode: 0o600 }));
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(file)),
        (db) => Effect.sync(() => db.close()),
      );
      const clock = yield* Clock.Clock;
      const store = approvalStore(db, (yield* LocalSecretPolicy).scanners, () =>
        clock.currentTimeMillisUnsafe(),
      );
      const peers = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks));
      const localLabel = yield* localMachineLabel;
      const services = yield* Effect.context<
        | Effect.Services<ReturnType<typeof pluginsForThread> | ReturnType<typeof levelFor>>
        | SqlClient.SqlClient
      >();
      const personRevision = (thread: ThreadId, turn: RunId) =>
        personTurnRevision(threads, thread, turn).pipe(
          Effect.provideContext(services),
          Effect.orElseSucceed(() => undefined),
        );
      const revision = yield* SubscriptionRef.make(0);
      const changed = SubscriptionRef.update(revision, (n) => n + 1);
      const maskedCalls = new Map<string, { args: string; context: string }>();
      const internalCards = new Map<string, SensitiveCard>();
      const waiting = new Map<string, Deferred.Deferred<McpSchema.CallToolResult>>();
      const wake = (id: string, result: McpSchema.CallToolResult) =>
        Effect.suspend(() => {
          const waiter = waiting.get(id);
          return waiter ? Deferred.succeed(waiter, result) : Effect.void;
        });
      const current = Effect.fn(function* (
        row: Pick<Approval, "threadId" | "turn"> & { id?: string },
      ) {
        const card = row.id === undefined ? undefined : internalCards.get(row.id);
        if (card?.stillCurrent && !(yield* card.stillCurrent)) return false;
        if (card?.standalone === true) return true;
        const shell = yield* threads.getThreadShell(ThreadId.make(row.threadId));
        return (
          !!shell &&
          !shell.archivedAt &&
          !shell.deletedAt &&
          (card
            ? card.run === undefined || card.run === shell.activeRunId
            : shell.activeRunId === row.turn)
        );
      });
      // Calls and rules of a thread that was archived or deleted are deleted with it, after their waiters hear.
      const purgeGone = Effect.gen(function* () {
        for (const id of store.threads()) {
          const shell = yield* threads.getThreadShell(ThreadId.make(id));
          if (shell && !shell.archivedAt && !shell.deletedAt) continue;
          const rows = store.list(id);
          if (
            Option.isSome(
              yield* Effect.findFirst(rows, (row) =>
                row.state === "pending" ? current(row) : Effect.succeed(false),
              ),
            )
          )
            continue;
          for (const row of rows) {
            if (row.state === "pending") store.expire(row.id);
            yield* internalCards.get(row.id)?.refuse ?? Effect.void;
            internalCards.delete(row.id);
            yield* wake(row.id, resultError("The original turn has ended."));
          }
          store.deleteThread(id);
        }
      }).pipe(Effect.orElseSucceed(() => undefined));
      const destination = Effect.fn(function* (id: ThreadId, endpoint?: string, remote?: string) {
        const shell = yield* threads.getThreadShell(id);
        if (!shell) return yield* error("Thread unavailable.");
        const owner = (yield* threadWorkspace(id, shell.projectId, env))?.owner;
        const origin = owner?.relay?.origin ?? null;
        return {
          origin,
          key: yield* encode(
            destinationKeyParts(
              [shell.projectId, owner?.id ?? null, origin, endpoint ?? null],
              remote,
            ),
          ),
        };
      }, Effect.provideContext(services));
      const execute = Effect.fn(
        function* (
          row: Pick<
            Approval,
            "threadId" | "turn" | "source" | "name" | "sensitive" | "destination" | "authorized"
          > & { id?: string },
          ctx: CallContext,
          args: Readonly<Record<string, unknown>>,
        ) {
          const thread = ThreadId.make(row.threadId);
          const target = { environmentId: env, threadId: thread };
          const policy = yield* workspacePolicyFor(target);
          const listed =
            policy?.approvals?.asksFirst(safeguardedTool(row.source, row.name)) === true;
          const requireAuthority = Effect.gen(function* () {
            if (!(yield* current(row))) return yield* error("The original turn has ended.");
            if (
              policy?.deviceConfirmation &&
              row.authorized === "rule" &&
              (ctx.authorityRevision === undefined ||
                (yield* personRevision(thread, RunId.make(row.turn))) !== ctx.authorityRevision)
            )
              return yield* error(
                "This turn's authority changed. Ask the person before trying again.",
              );
          });
          const permitted = Effect.gen(function* () {
            if (!(yield* current(row)) || !(yield* activity.active(thread)))
              return yield* error("The original turn has ended.");
            const level = yield* levelFor(thread, row.source);
            if (ctx.reads ? level === "none" : level !== "read_write")
              return yield* error("This source no longer has write access.");
            // The person or their company may have turned the row Off since the call was held.
            const refusal = !policy?.approvals
              ? yield* companyRefusal(threads, thread, row.source, row.name)
              : (yield* callSetting(threads, thread, row.source, row.name)).value === "off"
                ? offMessage(row.name)
                : undefined;
            if (refusal) return yield* error(refusal);
          });
          const remote = remoteEnvironment(args, ctx.caller.environmentId);
          if (listed && row.authorized !== "person") return yield* error(sensitiveApprovalRequired);
          if ((yield* destination(thread, ctx.transport?.endpoint, remote)).key !== row.destination)
            return yield* error("The tool source changed.");
          yield* permitted;
          if (row.source === toolkitSource) {
            if (!knownDispatch("mcp", row.name)) return yield* error(sensitiveApprovalRequired);
            yield* requireAuthority;
            const mainChange = mainChangeAction(row.name, args);
            if (mainChange && row.authorized !== "person")
              return yield* error(
                yield* mainOrchestratorRequestRequired({ ...target, ...policyTargetOf(args) }),
              );
            let toolArgs = args;
            let approvedMovePlan: LinkedMoveRolePlan | undefined;
            if (
              remote !== undefined &&
              row.name === "banneret_thread_move" &&
              args.action === "move"
            ) {
              const { rolePlan, ...moveArgs } = args;
              if (listed && (row.authorized !== "person" || !isLinkedMoveRolePlan(rolePlan)))
                return yield* error(
                  "This move needs a new approval with the thread's current roles.",
                );
              approvedMovePlan = isLinkedMoveRolePlan(rolePlan) ? rolePlan : undefined;
              toolArgs = moveArgs;
            }
            return yield* server.callTool({ name: row.name, arguments: toolArgs }).pipe(
              Effect.provideService(ApprovedLinkedMovePlan, approvedMovePlan),
              Effect.provideService(McpSchema.McpServerClient, client),
              Effect.provideService(McpInvocationContext, {
                ...ctx.caller,
                capabilities: new Set(ctx.caller.capabilities),
              }),
              Effect.provideService(replay, row.name),
              Effect.provideService(ConfirmedMainChange, mainChange),
              Effect.provideService(
                LinkedWriteApprovalGuard,
                requireAuthority.pipe(
                  Effect.mapError(
                    (failure) =>
                      new OrchestratorMcpFailure({
                        code: "capability_denied",
                        message: failure.message,
                      }),
                  ),
                ),
              ),
              Effect.provideService(
                SensitiveCallApproval,
                row.authorized === "person"
                  ? { name: row.name, args: toolArgs, payloadHash: payloadHash(toolArgs) }
                  : undefined,
              ),
            );
          }
          const records = yield* threads.getThreadRecords(thread, []);
          const plugin = (yield* pluginsForThread(records.thread, env)).find(
            (p) =>
              pluginSource(p.manifest.source) === row.source &&
              p.endpoint === ctx.transport?.endpoint,
          );
          if (!plugin) return yield* error("The original tool source is unavailable.");
          const owner = (yield* threadWorkspace(thread, records.thread.projectId, env))?.owner;
          if (!(yield* pluginToolAvailable(row.name, plugin, owner)))
            return yield* error(unavailableMessage);
          const transport = ctx.transport;
          if (!transport) return yield* error("The stored transport is unavailable.");
          const wire = yield* decodeWire(transport.body);
          if (
            wire.params.name !== row.name ||
            payloadHash(wire.params.arguments ?? {}) !== payloadHash(args)
          )
            return yield* error(sensitiveApprovalRequired);
          yield* permitted;
          // Owners may have changed since the call was held.
          if (
            isPersonTool(row.name) ||
            (plugin.company && !offeredToThread(row.name, plugin.company))
          )
            return yield* error("The tool source changed.");
          if (
            !plugin.company &&
            isPluginMemoryTool(row.name, plugin.manifest.toolPrefix) &&
            !(yield* memoryEnabled)
          )
            return yield* error("Banneret memory is off on this machine.");
          const taskTool = plugin.company?.owns.includes("tasks")
            ? contractName(row.name, plugin.company.prefix)
            : undefined;
          if (plugin.company && (taskTool === "tasks_claim" || taskTool === "tasks_release")) {
            // The lease lock orders this claim against a workspace move of the same thread.
            const answer = yield* withThreadLeaseLock(
              callTaskWrite(
                plugin.relayOrigin,
                plugin.company,
                thread,
                taskTool,
                args,
                requireAuthority.pipe(
                  Effect.mapError(
                    (failure) =>
                      new TaskLeaseError({
                        reason: "refused",
                        detail: failure.message,
                      }),
                  ),
                ),
              ).pipe(Effect.mapError((failure) => error(failure.detail))),
            );
            const missed = yield* followClaim({
              threadId: thread,
              relayOrigin: plugin.relayOrigin,
              source: plugin.company,
              tool: row.name,
              args,
              result: { structuredContent: answer },
              issues: threadIssues,
              threads,
            });
            return new McpSchema.CallToolResult({
              structuredContent: answer,
              content: [
                {
                  type: "text",
                  text: answer.detail ?? (missed ? `${answer.status}. ${missed}` : answer.status),
                },
              ],
            });
          }
          // A company source gets the sign-in as it is now, not as it was when the call was held.
          const access = plugin.company
            ? yield* sourceAccess(plugin.relayOrigin, plugin.company)
            : { state: "ready" as const, token: plugin.token };
          if (access.state !== "ready")
            return yield* error(`You are not signed in to ${plugin.manifest.description}.`);
          yield* requireAuthority;
          const send = (bearer: string) =>
            Effect.tryPromise({
              try: (signal) =>
                forward(
                  new Request(plugin.endpoint, { method: "POST", headers: transport.headers }),
                  plugin.endpoint,
                  bearer,
                  signal,
                  transport.body,
                ),
              catch: () => error("The plugin did not return a tool result."),
            });
          const answered = plugin.company
            ? yield* sendAsPerson(plugin.relayOrigin, plugin.company, access.token, send)
            : { response: yield* send(access.token), token: access.token, undecided: false };
          const sent = answered.response;
          if (sent.status === 401 && plugin.company && plugin.company.auth !== "none") {
            if (!answered.undecided)
              yield* applyCredential(plugin.relayOrigin, plugin.company.id, {
                type: "rejected",
                token: answered.token,
                as: "expired",
              });
            return yield* error(`You are not signed in to ${plugin.manifest.description}.`);
          }
          const response = yield* Effect.tryPromise({
            try: () => rpcResponse(sent, wire.id),
            catch: () => error("The plugin did not return a tool result."),
          });
          if (response.error) return resultError(String(response.error.message));
          return yield* decodeToolResult(response.result);
        },
        Effect.provideContext(services),
        Effect.match({
          onSuccess: (result) => result,
          onFailure: (e) =>
            resultError(
              isApprovalError(e) || isMcpFailure(e) ? e.message : "The stored call failed.",
            ),
        }),
      );
      const executeStored = Effect.fnUntraced(
        function* (row: Approval) {
          const original = maskedCalls.get(row.id);
          maskedCalls.delete(row.id);
          if (row.context === "null" && !original)
            return resultError("The original call is no longer available.");
          const ctx = (yield* decode((original ?? row).context)) as CallContext;
          if (
            row.authorized === "" &&
            (ctx.caller.client || ctx.caller.thread?.threadId !== row.threadId)
          )
            return resultError("The original authenticated request is no longer available.");
          const args = yield* decodeArgs((original ?? row).args);
          return yield* execute(row, ctx, args);
        },
        Effect.orElseSucceed(() => resultError("The stored call failed.")),
      );
      const run = Effect.fn(function* (row: Approval) {
        const internal = internalCards.get(row.id);
        const execution = internal
          ? internal.approve.pipe(
              Effect.flatMap((ok) => {
                if (!ok)
                  return Effect.succeed(resultError("The original action is no longer available."));
                return (internal.completion ?? Effect.succeed(null)).pipe(
                  Effect.map((failure) =>
                    failure === null
                      ? new McpSchema.CallToolResult({
                          content: [{ type: "text", text: "Approved." }],
                        })
                      : resultError(failure),
                  ),
                );
              }),
            )
          : executeStored(row);
        const args = yield* decodeArgs(row.args).pipe(Effect.orElseSucceed(() => undefined));
        const roleSet = isOrchestratorSet(row.name, args);
        const outcome = yield* execution.pipe(
          Effect.timeoutOrElse({
            duration: roleSet ? orchestratorSetTimeout : "10 minutes",
            orElse: () =>
              Effect.succeed(
                resultError(
                  roleSet
                    ? orchestratorSetTimeoutMessage
                    : "The call did not return a result in time. Its outcome is unknown.",
                ),
              ),
          }),
          Effect.interruptible,
          Effect.exit,
        );
        const result = Exit.isSuccess(outcome)
          ? outcome.value
          : resultError("The call ended without returning a result. Its outcome is unknown.");
        let reason = result.isError ? toolFailure(result) : "";
        if (result.isError && row.authorized === "person") {
          const remote = remoteEnvironment(internal?.target ?? args, env);
          const link =
            remote && peers
              ? yield* peers
                  .get(EnvironmentId.make(remote))
                  .pipe(Effect.catchCause(() => Effect.succeedNone))
              : Option.none();
          const endpoint = internal?.surface === "upstream" ? internal.target.endpoint : undefined;
          const upstream = typeof endpoint === "string" ? URL.parse(endpoint)?.hostname : undefined;
          const machine = Option.isSome(link)
            ? link.value.label
            : (remote ?? upstream ?? localLabel);
          reason = `Approved, but ${machine} refused: ${reason}`;
        }
        internalCards.delete(row.id);
        store.finish(row.id, result.isError ? "failed" : "ran", reason);
        yield* changed;
        yield* wake(row.id, result);
        return result;
      }, Effect.uninterruptible);
      const publishExpiry = Effect.fnUntraced(function* (id: string, reason: string) {
        yield* internalCards.get(id)?.refuse ?? Effect.void;
        internalCards.delete(id);
        yield* wake(id, resultError(reason));
        yield* changed;
      });
      const endPending = Effect.fnUntraced(function* (id: string, reason: string) {
        if (store.expire(id, reason)) yield* publishExpiry(id, reason);
      }, Effect.uninterruptible);
      const timedOutMessage = (row: Approval) => approvalTimeoutMessage(row.expires - row.created);
      const expireDue = Effect.gen(function* () {
        for (const row of store.due()) yield* endPending(row.id, timedOutMessage(row));
      });
      yield* expireDue;
      yield* SubscriptionRef.changes(revision).pipe(
        Stream.map(() => store.nextExpiry()),
        Stream.changes,
        Stream.switchMap((deadline) =>
          deadline === undefined
            ? Stream.empty
            : Stream.fromEffect(
                Effect.gen(function* () {
                  for (;;) {
                    const remaining = deadline - (yield* clock.currentTimeMillis);
                    if (remaining <= 0) break;
                    yield* Effect.sleep(remaining);
                  }
                  yield* expireDue;
                }),
              ),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const expire = Effect.fn(function* (row: Approval) {
        if (row.state === "pending") {
          if ((yield* clock.currentTimeMillis) >= row.expires)
            yield* endPending(row.id, timedOutMessage(row));
          else if (!(yield* current(row)))
            yield* endPending(row.id, "The original turn has ended.");
        }
        return store.get(row.id);
      });
      const policyTarget = (row: Approval): WorkspacePolicyTarget => ({
        environmentId: env,
        ...(row.source !== "banneret-background" && { threadId: row.threadId }),
        ...internalCards.get(row.id)?.policyTarget,
      });
      const machine: Machine = {
        target: (id) =>
          Effect.try({
            try: () => policyTarget(store.get(id)),
            catch: () => error("Call approval not found."),
          }).pipe(Effect.orElseSucceed(() => undefined)),
        alwaysAsks: (id) => internalCards.get(id)?.always === true,
        answering: (thread) =>
          activeRun(threads, thread).pipe(
            Effect.map(
              (run) => !!run && (!!answeringAsk(run.userMessageId) || isRecipeRunThread(thread)),
            ),
            Effect.mapError((e) => error(e.message)),
          ),
        confirmedDevice: (sessionId) =>
          wasConfirmedDevice(sessionId).pipe(
            Effect.provideContext(services),
            Effect.orElseSucceed(() => false),
          ),
        refusal: (thread, name) =>
          companyRefusal(threads, thread, toolkitSource, name).pipe(
            Effect.provideContext(services),
          ),
        updates: SubscriptionRef.changes(revision),
        awaitOutcome: (row) =>
          row.state !== "running"
            ? Effect.succeed(row)
            : SubscriptionRef.changes(revision).pipe(
                Stream.map(() => {
                  try {
                    return store.get(row.id);
                  } catch {
                    return { ...row, state: "unknown" as const };
                  }
                }),
                Stream.filter((current) => current.state !== "running"),
                Stream.runHead,
                Effect.map(Option.getOrElse(() => row)),
              ),
        submit: Effect.fn(
          function* (scope, source, name, args, sensitive, transport, reads) {
            if (!scope.thread) return yield* error("A Hub thread is required.");
            const thread = scope.thread.threadId;
            const shell = yield* threads.getThreadShell(thread);
            if (!shell?.activeRunId || !(yield* activity.active(thread)))
              return yield* error("The original turn has ended.");
            const level = yield* levelFor(thread, source);
            if (reads ? level === "none" : level !== "read_write")
              return yield* error("Write access is required.");
            const target = { environmentId: env, threadId: thread };
            const policy = yield* workspacePolicyFor(target);
            const approvals = policy?.approvals;
            const listed = approvals?.asksFirst(safeguardedTool(source, name)) === true;
            const setting = approvals
              ? yield* callSetting(threads, thread, source, name)
              : undefined;
            const refusal = !setting
              ? yield* companyRefusal(threads, thread, source, name)
              : setting.value === "off"
                ? offMessage(name)
                : undefined;
            if (refusal) return resultError(refusal);
            const records = yield* threads.getThreadRecords(thread, ["runs"], {
              runIds: [shell.activeRunId],
            });
            const messageId = records.runs.find((r) => r.id === shell.activeRunId)?.userMessageId;
            if (
              !reads &&
              thread.startsWith("review-") &&
              messageId &&
              answeringAsk(messageId) &&
              !(yield* usesOwnerAnswerPolicy(thread, messageId))
            )
              return yield* error(
                "This review is read only. Its owner can post findings from the result card.",
              );
            const remote = remoteEnvironment(args, scope.environmentId);
            const bound = yield* destination(thread, transport?.endpoint, remote);
            const encodedArgs = yield* encode(args ?? {});
            const message = messageId
              ? (yield* threads.getMessagesById(thread, [messageId])).get(messageId)
              : undefined;
            const own =
              message !== undefined &&
              !message.senderThreadId &&
              !message.linkedSender &&
              !isLinkedThread(shell) &&
              !shell.delegatedFrom;
            const deviceBound = policy?.deviceConfirmation === true;
            const authorityRevision =
              !approvals || !deviceBound || listed || isRecipeRunThread(thread)
                ? undefined
                : yield* personRevision(thread, shell.activeRunId);
            const original = {
              args: encodedArgs,
              context: yield* encode({
                caller: { ...scope, capabilities: [...scope.capabilities] },
                transport,
                authorityRevision,
                ...(reads && { reads: true }),
              }),
            };
            const safe = yield* approvalSecrets(
              name,
              bound.origin,
              original.args,
              original.context,
            );
            if ("refusal" in safe) return resultError(safe.refusal);
            // A card waits for a call on the role's list, one the person set to Ask, or one holding a secret.
            if (!approvals || !setting || (!listed && setting.value !== "ask" && !safe.masked))
              return yield* execute(
                {
                  threadId: thread,
                  turn: shell.activeRunId,
                  source,
                  name,
                  sensitive,
                  destination: bound.key,
                  authorized: "",
                },
                { caller: scope, ...(transport && { transport }), ...(reads && { reads: true }) },
                yield* decodeArgs(encodedArgs),
              );
            const allowAlways =
              !listed &&
              !safe.masked &&
              own &&
              !isRecipeRunThread(thread) &&
              (!deviceBound || authorityRevision !== undefined);
            // A rule never beats a company lock or an unreadable policy.
            const ruleEligible = allowAlways && !ruleBlockedBy.has(setting.source);
            const turn = shell.activeRunId;
            const held = holdOrRefuse(() =>
              store.hold(
                {
                  threadId: thread,
                  threadTitle:
                    messageId && answeringAsk(messageId)
                      ? shell.title + " (answering an agent question)"
                      : shell.title,
                  sensitive,
                  destination: bound.key,
                  turn,
                  source,
                  name,
                  args: safe.args,
                  context: safe.context,
                  allowAlways,
                  waitMs: approvals.expiryMinutes * 60_000,
                },
                original.args,
                ruleEligible,
              ),
            );
            if (isHeldCallCapReached(held)) return resultError(held.message);
            const row = held;
            if (row.state === "refused") return resultError(row.reason);

            const waiter = Deferred.makeUnsafe<McpSchema.CallToolResult>();
            if (safe.masked) maskedCalls.set(row.id, original);
            waiting.set(row.id, waiter);
            return yield* Effect.gen(function* () {
              if (row.state === "running") yield* Effect.forkIn(run(row), machineScope);
              yield* changed;
              return yield* Deferred.await(waiter);
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  waiting.delete(row.id);
                  if (maskedCalls.delete(row.id) || isOrchestratorSet(name, args))
                    store.expire(row.id);
                }).pipe(Effect.andThen(changed)),
              ),
            );
          },
          Effect.provideContext(services),
          Effect.mapError((e) => error(e.message)),
        ),
        list: Effect.fn(
          function* (thread) {
            yield* purgeGone;
            const eligible = yield* Effect.filter(store.list(thread), (row) =>
              internalCards.get(row.id)?.always
                ? Effect.succeed(true)
                : resolveWorkspacePolicy("approvals", policyTarget(row)),
            );
            const rows = yield* Effect.forEach(eligible, (row) =>
              row.state === "pending" ? expire(row) : Effect.succeed(row),
            );
            return thread ? rows : rows.filter((r) => r.state === "pending");
          },
          Effect.mapError((e) => error(e.message)),
        ),
        decide: Effect.fn(
          function* (id, choice, actor, reason) {
            const existing = yield* expire(
              yield* Effect.try({
                try: () => store.get(id),
                catch: () => error("Call approval not found."),
              }),
            );
            if (choice === "always" && !existing.allowAlways)
              return yield* error("This call needs approval each time.");

            const {
              call: row,
              won,
              timedOut,
            } = yield* Effect.try({
              try: () => store.decide(id, choice, actor, reason),
              catch: (e) => error(String(e)),
            });
            if (timedOut) yield* publishExpiry(id, timedOutMessage(existing));
            if (!won) return row;
            yield* changed;
            if (row.state === "running") yield* Effect.forkIn(run(row), machineScope);
            if (row.state === "refused") {
              yield* internalCards.get(id)?.refuse ?? Effect.void;
              internalCards.delete(id);
              yield* wake(id, resultError(row.reason));
            }
            return store.get(id);
          },
          Effect.uninterruptible,
          Effect.mapError((e) => error(e.message)),
        ),
      };
      const turns = yield* activity.changes;
      yield* Effect.gen(function* () {
        const { active, threadId } = yield* PubSub.take(turns);
        if (active || store.list(threadId).length === 0) return;
        for (const row of store.list(threadId)) {
          if (
            row.state !== "pending" ||
            ((internalCards.has(row.id) || (yield* activity.active(threadId))) &&
              (yield* current(row)))
          )
            continue;
          store.expire(row.id);
          yield* wake(row.id, resultError("The original turn has ended."));
        }
        yield* purgeGone;
        yield* changed;
      }).pipe(Effect.forever, Effect.forkScoped);
      yield* registerSensitiveCards(
        env,
        Effect.fn("Banneret.raiseSensitiveCard")(
          function* (card) {
            if (store.sensitiveCardShown(card.key)) return true;
            const shell = yield* threads.getThreadShell(card.threadId);
            if (shell ? shell.archivedAt || shell.deletedAt : card.standalone !== true)
              return false;
            const args = yield* encode(card.target);
            const safe = yield* approvalSecrets(card.name, null, args, "{}");
            if ("refusal" in safe) return false;
            const held = holdOrRefuse(() =>
              store.hold({
                threadId: card.threadId,
                threadTitle:
                  card.name === "orchestrator.reconcile"
                    ? `${shell?.title ?? card.title ?? "Project"} (role needs confirmation)`
                    : (shell?.title ?? card.title ?? card.name),
                destination: card.key,
                sensitive: true,
                ...(card.waitMs !== undefined && { waitMs: card.waitMs }),
                turn: card.run ?? shell?.activeRunId ?? "",
                source: card.standalone ? "banneret-background" : "banneret-local",
                name: card.name,
                args: safe.args,
                context: "{}",
                allowAlways: false,
              }),
            );
            if (isHeldCallCapReached(held) || held.state !== "pending") return false;
            internalCards.set(held.id, card);
            if (card.waitEnded)
              yield* Effect.forkIn(
                card.waitEnded.pipe(Effect.flatMap((reason) => endPending(held.id, reason))),
                machineScope,
              );
            yield* changed;
            return true;
          },
          Effect.orElseSucceed(() => false),
        ),
      );
      machines.set(env, machine);
      yield* Effect.addFinalizer(() => Effect.sync(() => machines.delete(env)));
      const needsCard = Effect.fnUntraced(function* (row: Approval) {
        const card = internalCards.get(row.id);
        if (card?.always) return true;
        const target = policyTarget(row);
        const approvals = (yield* workspacePolicyFor(target))?.approvals;
        if (!approvals) return false;
        if (card) return approvals.asksFirst(card.tool ?? { tool: row.name });
        if (row.context === "null" || approvals.asksFirst(safeguardedTool(row.source, row.name)))
          return true;
        const thread = ThreadId.make(row.threadId);
        return (yield* callSetting(threads, thread, row.source, row.name)).value === "ask";
      }, Effect.provideContext(services));
      // A safeguard turned off: a waiting call that no longer needs a card runs while its turn is open.
      const releaseUnneeded = Effect.gen(function* () {
        for (const row of store.list()) {
          if (row.state !== "pending" || (yield* needsCard(row))) continue;
          if (!(yield* current(row).pipe(Effect.orElseSucceed(() => false))))
            yield* endPending(row.id, "The original turn has ended.");
          else if (store.release(row.id)) {
            yield* Effect.forkIn(run(row), machineScope);
            yield* changed;
          }
        }
      });
      // A role change asked before a restart has no caller left to hear its answer.
      for (const row of store.list())
        if (
          isOrchestratorSet(
            row.name,
            yield* decodeArgs(row.args).pipe(Effect.orElseSucceed(() => undefined)),
          ) &&
          (yield* needsCard(row))
        )
          yield* endPending(row.id, "The original request is no longer available.");
      yield* releaseUnneeded;
      yield* workspacePolicyChanges.pipe(
        Stream.runForEach(() => releaseUnneeded),
        Effect.forkScoped,
      );
    }),
  ).pipe(Layer.provide(mcp.layer));
import {
  admitPeerWrite,
  peerApprovalHeader,
  peerApprovalNeeded,
  peerPrepareTool,
} from "../peerApproval.ts";

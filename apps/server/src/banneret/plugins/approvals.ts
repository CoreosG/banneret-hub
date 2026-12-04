import { usesOwnerAnswerPolicy } from "../chat/turnPolicy.ts";
import { LocalSecretPolicy } from "../safety/localSecretPolicy.ts";
import { approvalSecrets } from "../safety/approvalSecrets.ts";
import { unavailableMessage } from "../Features.ts";
import { pluginToolAvailable } from "./features.ts";
import { memoryEnabled, isPluginMemoryTool } from "../memory/settings.ts";
import { activeRun, answeringAsk } from "../chat/AnswerTurn.ts";
import * as NodeSqlite from "node:sqlite";
import { EnvironmentId, OrchestratorMcpFailure, RunId, ThreadId } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { McpSchema, type McpServer } from "effect/ai";
import { forward, type StoredTransport } from "./transport.ts";
import { rpcResponse } from "./catalog.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PreviewAgentActivity } from "../../preview/PreviewAgentActivity.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { approvalStore, expiredByAgeMessage, type Approval, type Choice } from "./approvalStore.ts";
import { classify, levelFor, pluginSource, toolkitSource } from "./levels.ts";
import { heldMovePlaces } from "../heldMovePlaces.ts";
import { threadWorkspace } from "./workspace.ts";
import { allowWithdrawn, allowsWithoutCard, coveredCall } from "./workspaceRelay.ts";
import { pluginsForThread } from "./session.ts";
import { contractName, isPersonTool, offeredToThread } from "../sources/filters.ts";
import { applyCredential, sourceAccess } from "../sources/tokens.ts";
import { followClaim } from "../sources/taskLink.ts";
import {
  ApprovedCall,
  isOrchestratorRead,
  isReadAction,
  orchestratorReadAccess,
  orchestratorReadTimeout,
  orchestratorReadTimeoutMessage,
} from "../agents/threadTools.ts";
import { withThreadLeaseLock } from "../lease/ThreadLeaseOwnership.ts";
import { TurnEndCalls } from "../agents/turnEndCalls.ts";
import { callTaskWrite } from "../sources/providerLeases.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";

const isApprovalError = Schema.is(McpSchema.InvalidParams);
const error = (message: string) => new McpSchema.InvalidParams({ message });
const resultError = (text: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text }] });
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
    Schema.Struct({ id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])) }),
  ),
);
const decodeToolResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult);
const decode = Schema.decodeEffect(json);
interface CallContext {
  caller: McpInvocationScope;
  transport?: StoredTransport;
}
interface Machine {
  answering: (thread: ThreadId) => Effect.Effect<boolean, McpSchema.InvalidParams>;
  updates: Stream.Stream<number>;
  submit: (
    scope: McpInvocationScope,
    source: string,
    name: string,
    args: unknown,
    sensitive: boolean,
    transport?: StoredTransport,
  ) => Effect.Effect<McpSchema.CallToolResult, McpSchema.InvalidParams>;
  list: (threadId?: string) => Effect.Effect<Approval[], McpSchema.InvalidParams>;
  decide: (
    id: string,
    choice: Choice,
    actor: string,
    reason: string,
  ) => Effect.Effect<Approval, McpSchema.InvalidParams>;
}
const machines = new Map<string, Machine>();
export const approvalMachine = (id: EnvironmentId) =>
  Effect.fromNullishOr(machines.get(id)).pipe(
    Effect.mapError(() => error("The approval service is unavailable.")),
  );

type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];
export function holdWrite(options: Registration): Registration["handle"] {
  const tool = options.tool;
  if (
    tool.name === "banneret_agent_answer" ||
    tool.name === "banneret_agent_ask" ||
    (tool.annotations?.readOnlyHint === true && !tool.annotations.destructiveHint)
  )
    return options.handle;
  const normallyHeld = tool.name.startsWith("banneret_") && classify(tool) !== "read";
  return (args) => {
    if (isOrchestratorRead(tool.name, args))
      return Effect.flatMap(orchestratorReadAccess, (check) =>
        Effect.flatMap(check, (allowed) =>
          allowed ? options.handle(args) : Effect.fail(error("A Hub thread is required.")),
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: orchestratorReadTimeout,
          orElse: () => Effect.succeed(resultError(orchestratorReadTimeoutMessage)),
        }),
      );
    if (isReadAction(tool.name, args)) return options.handle(args);
    return Effect.gen(function* () {
      if ((yield* replay) === tool.name)
        return yield* options.handle(args).pipe(Effect.provideService(replay, undefined));
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      if (
        !normallyHeld &&
        (!scope?.thread ||
          !(yield* (
            machines.get(scope.environmentId)?.answering(scope.thread.threadId) ??
            Effect.succeed(false)
          )))
      )
        return yield* options.handle(args);
      if (!scope?.thread) return yield* error("A Hub thread is required.");
      return yield* (yield* approvalMachine(scope.environmentId)).submit(
        scope,
        toolkitSource,
        tool.name,
        args,
        classify(tool) === "sensitive",
      );
    });
  };
}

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
      const store = approvalStore(db, (yield* LocalSecretPolicy).scanners);
      const turnEndCalls = yield* Effect.serviceOption(TurnEndCalls);
      const services =
        yield* Effect.context<
          Effect.Services<ReturnType<typeof pluginsForThread> | ReturnType<typeof levelFor>>
        >();
      const revision = yield* SubscriptionRef.make(0);
      const changed = SubscriptionRef.update(revision, (n) => n + 1);
      const maskedCalls = new Map<string, { args: string; context: string }>();
      const waiting = new Map<string, Deferred.Deferred<McpSchema.CallToolResult>>();
      const wake = (id: string, result: McpSchema.CallToolResult) =>
        Effect.suspend(() => {
          const waiter = waiting.get(id);
          return waiter ? Deferred.succeed(waiter, result) : Effect.void;
        });
      const current = Effect.fn(function* (row: Approval) {
        const shell = yield* threads.getThreadShell(ThreadId.make(row.threadId));
        return shell?.activeRunId === row.turn && !shell.archivedAt && !shell.deletedAt;
      });
      const destination = Effect.fn(function* (id: ThreadId, endpoint?: string) {
        const shell = yield* threads.getThreadShell(id);
        if (!shell) return yield* error("Thread unavailable.");
        const owner = (yield* threadWorkspace(id, shell.projectId, env))?.owner;
        const origin = owner?.relay?.origin ?? null;
        return {
          origin,
          key: yield* encode([shell.projectId, owner?.id ?? null, origin, endpoint ?? null]),
        };
      }, Effect.provideContext(services));
      const execute = Effect.fn(
        function* (row: Approval) {
          const thread = ThreadId.make(row.threadId);
          const original = maskedCalls.get(row.id);
          maskedCalls.delete(row.id);
          if (row.context === "null" && !original)
            return yield* error("The original call is no longer available.");
          const ctx = (yield* decode((original ?? row).context)) as CallContext;
          const args = yield* decodeArgs((original ?? row).args);
          const permitted = Effect.gen(function* () {
            if (!(yield* current(row)) || !(yield* activity.active(thread)))
              return yield* error("The original turn has ended.");
            if ((yield* levelFor(thread, row.source)) !== "read_write")
              return yield* error("This source no longer has write access.");
          });
          if ((yield* destination(thread, ctx.transport?.endpoint)).key !== row.destination)
            return yield* error("The tool source changed.");
          yield* permitted;
          if (row.source === toolkitSource) {
            return yield* server.callTool({ name: row.name, arguments: args }).pipe(
              Effect.provideService(McpSchema.McpServerClient, client),
              Effect.provideService(McpInvocationContext, {
                ...ctx.caller,
                capabilities: new Set(ctx.caller.capabilities),
              }),
              Effect.provideService(replay, row.name),
              Effect.provideService(
                ApprovedCall,
                Option.isNone(turnEndCalls)
                  ? undefined
                  : {
                      runAtTurnEnd: (note: string) =>
                        Effect.try({
                          try: () => store.runAtTurnEnd(row.id, note),
                          catch: () =>
                            new OrchestratorMcpFailure({
                              code: "orchestration_error",
                              message: "Could not keep this move for the turn's end.",
                            }),
                        }).pipe(
                          Effect.flatMap((kept) =>
                            kept
                              ? Effect.void
                              : Effect.fail(
                                  new OrchestratorMcpFailure({
                                    code: "orchestration_error",
                                    message: "A move approved later replaced this one.",
                                  }),
                                ),
                          ),
                        ),
                    },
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
              callTaskWrite(plugin.relayOrigin, plugin.company, thread, taskTool, args),
            ).pipe(Effect.mapError((failure) => error(failure.detail)));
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
          const sent = yield* Effect.tryPromise({
            try: (signal) =>
              forward(
                new Request(plugin.endpoint, { method: "POST", headers: transport.headers }),
                plugin.endpoint,
                access.token,
                signal,
                transport.body,
              ),
            catch: () => error("The plugin did not return a tool result."),
          });
          if (sent.status === 401 && plugin.company && plugin.company.auth !== "none") {
            yield* applyCredential(plugin.relayOrigin, plugin.company.id, {
              type: "rejected",
              token: access.token,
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
          onFailure: (e) => resultError(isApprovalError(e) ? e.message : "The stored call failed."),
        }),
      );
      const run = Effect.fn(function* (row: Approval) {
        const result = yield* execute(row);
        store.finish(row.id, result.isError ? "failed" : "ran");
        yield* changed;
        // The turn may have ended while the call ran, before it was kept for the turn's end.
        if (store.get(row.id).state === "scheduled") yield* runEndedTurns(row.threadId);
        yield* wake(row.id, result);
        return result;
      });
      const expired = (row: Approval) =>
        resultError(
          row.reason === expiredByAgeMessage ? row.reason : "The original turn has ended.",
        );
      // A call kept for its turn's end runs once that turn is over, with the approval it had: the
      // source must still be writable and bound where it was, and the tool checks its own rules again.
      // Nobody clicked a call Workspace & relay let run, so Allow must still cover it now.
      const executeAtTurnEnd = Effect.fn(function* (row: Approval) {
        if (Option.isNone(turnEndCalls)) return yield* error("The stored call failed.");
        const thread = ThreadId.make(row.threadId);
        const ctx = (yield* decode(row.context)) as CallContext;
        const args = yield* decodeArgs(row.args);
        if ((yield* destination(thread, ctx.transport?.endpoint)).key !== row.destination)
          return yield* error("The tool source changed.");
        if ((yield* levelFor(thread, row.source)) !== "read_write")
          return yield* error("This source no longer has write access.");
        if (
          row.authorized !== "person" &&
          row.authorized !== "rule" &&
          !(yield* allowsWithoutCard(threads, thread, row.name, args, RunId.make(row.turn)))
        )
          return yield* error(allowWithdrawn);
        const run = yield* turnEndCalls.value.runner(row.name);
        yield* run(thread, args).pipe(Effect.mapError((e) => error(e.message)));
      }, Effect.provideContext(services));
      const runAtTurnEnd = Effect.fn(function* (id: string) {
        if (!store.claimAtTurnEnd(id)) return;
        yield* changed;
        const failure = yield* executeAtTurnEnd(store.get(id)).pipe(
          Effect.matchCause({
            onSuccess: () => undefined,
            onFailure: (cause) => {
              const e = Cause.findErrorOption(cause);
              return Option.isSome(e) && isApprovalError(e.value)
                ? e.value.message
                : "The stored call failed.";
            },
          }),
        );
        store.finish(id, failure === undefined ? "ran" : "failed", failure ?? "");
        yield* changed;
      });
      const ended = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
      /** Whether the kept call's turn has ended. Fails when its run cannot be read. */
      const turnEnded = (call: { threadId: string; turn: string }) =>
        threads
          .getThreadRecords(ThreadId.make(call.threadId), ["runs"], {
            runIds: [RunId.make(call.turn)],
          })
          .pipe(
            Effect.flatMap((records) => {
              const run = records.runs.find((candidate) => candidate.id === call.turn);
              return run ? Effect.succeed(ended.has(run.status)) : Effect.fail("missing run");
            }),
          );
      // One lookup loop per kept call. A lookup that fails never runs or fails the call: it stays
      // kept until a turn-end event, a later lookup, or the next start says its turn ended.
      const checking = new Set<string>();
      const checkTurn = Effect.fn(function* (call: { id: string; threadId: string; turn: string }) {
        if (checking.has(call.id)) return;
        checking.add(call.id);
        const done = yield* turnEnded(call).pipe(
          Effect.retry({
            times: 12,
            schedule: Schedule.exponential("1 second").pipe(
              Schedule.modifyDelay(({ duration }) =>
                Effect.succeed(Duration.min(duration, Duration.minutes(5))),
              ),
            ),
          }),
          Effect.ensuring(Effect.sync(() => checking.delete(call.id))),
          Effect.orElseSucceed(() => false),
        );
        if (done) yield* runAtTurnEnd(call.id);
      });
      /** `endedRun`: an event just reported this run ended, so its record need not be read. */
      const runEndedTurns = Effect.fn(function* (threadId?: string, endedRun?: string) {
        for (const call of store.waitingForTurnEnd()) {
          if (threadId !== undefined && call.threadId !== threadId) continue;
          // The move takes locks and writes events, and a lookup may retry, so neither holds up
          // this event stream.
          yield* Effect.forkIn(
            (call.turn === endedRun ? runAtTurnEnd(call.id) : checkTurn(call)).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("A call kept for a turn's end could not run", cause),
              ),
            ),
            machineScope,
          );
        }
      });
      const expire = Effect.fn(function* (row: Approval) {
        if (row.state === "pending" && !(yield* current(row))) store.expire(row.id);
        const actual = store.get(row.id);
        if (actual.state === "expired") yield* wake(row.id, expired(actual));
        return actual;
      });
      // Needs you keeps a call that expired by age until its thread starts another turn.
      const stillWaiting = Effect.fn(function* (row: Approval) {
        if (row.state === "pending") return true;
        const shell = yield* threads.getThreadShell(ThreadId.make(row.threadId));
        return !!shell && shell.latestRunId === row.turn && !shell.archivedAt && !shell.deletedAt;
      });
      const machine: Machine = {
        answering: (thread) =>
          activeRun(threads, thread).pipe(
            Effect.map((run) => !!run && !!answeringAsk(run.userMessageId)),
            Effect.mapError((e) => error(e.message)),
          ),
        updates: SubscriptionRef.changes(revision),
        submit: Effect.fn(
          function* (scope, source, name, args, sensitive, transport) {
            if (!scope.thread) return yield* error("A Hub thread is required.");
            const thread = scope.thread.threadId;
            const shell = yield* threads.getThreadShell(thread);
            if (!shell?.activeRunId || !(yield* activity.active(thread)))
              return yield* error("The original turn has ended.");
            if ((yield* levelFor(thread, source)) !== "read_write")
              return yield* error("Write access is required.");
            const records = yield* threads.getThreadRecords(thread, ["runs"], {
              runIds: [shell.activeRunId],
            });
            const messageId = records.runs.find((r) => r.id === shell.activeRunId)?.userMessageId;
            if (
              thread.startsWith("review-") &&
              messageId &&
              answeringAsk(messageId) &&
              !(yield* usesOwnerAnswerPolicy(thread, messageId))
            )
              return yield* error(
                "This review is read only. Its owner can post findings from the result card.",
              );
            const message = messageId
              ? (yield* threads.getMessagesById(thread, [messageId])).get(messageId)
              : undefined;
            const own =
              message?.createdBy === "user" &&
              !message.senderThreadId &&
              !message.linkedSender &&
              !shell.linkOrigin &&
              !shell.delegatedFrom;
            const bound = yield* destination(thread, transport?.endpoint);
            const original = {
              args: yield* encode(args ?? {}),
              context: yield* encode({
                caller: { ...scope, capabilities: [...scope.capabilities] },
                transport,
              }),
            };
            const safe = yield* approvalSecrets(
              name,
              bound.origin,
              original.args,
              original.context,
            );
            if ("refusal" in safe) return resultError(safe.refusal);
            // Workspace & relay: Allow runs a non-sensitive built-in write without a card.
            const allowed =
              coveredCall(source, sensitive, !!safe.masked) &&
              (yield* allowsWithoutCard(threads, thread, name, args));
            const places =
              source === "banneret" && name === "banneret_thread_move"
                ? yield* heldMovePlaces(threads, thread, args, env).pipe(
                    Effect.catchCause((cause) =>
                      Cause.hasInterrupts(cause)
                        ? Effect.interrupt
                        : Effect.logWarning("Could not name a held move's places", cause).pipe(
                            Effect.as(undefined),
                          ),
                    ),
                  )
                : undefined;
            const row = store.hold(
              {
                ...places,
                threadId: thread,
                threadTitle:
                  messageId && answeringAsk(messageId)
                    ? shell.title + " (answering an agent question)"
                    : shell.title,
                sensitive,
                destination: bound.key,
                turn: shell.activeRunId,
                source,
                name,
                args: safe.args,
                context: safe.context,
                allowAlways:
                  !safe.masked && !sensitive && own && !(messageId && answeringAsk(messageId)),
              },
              original.args,
              allowed,
            );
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
                  if (maskedCalls.delete(row.id)) store.expire(row.id);
                }).pipe(Effect.andThen(changed)),
              ),
            );
          },
          Effect.provideContext(services),
          Effect.mapError((e) => error(e.message)),
        ),
        list: Effect.fn(
          function* (thread) {
            const rows = yield* Effect.forEach(store.list(thread), (row) =>
              row.state === "pending" ? expire(row) : Effect.succeed(row),
            );
            if (thread) return rows;
            return yield* Effect.filter(
              rows.filter((r) => r.state === "pending" || r.reason === expiredByAgeMessage),
              stillWaiting,
            );
          },
          Effect.mapError((e) => error(e.message)),
        ),
        decide: Effect.fn(
          function* (id, choice, actor, reason) {
            yield* expire(
              yield* Effect.try({
                try: () => store.get(id),
                catch: () => error("Call approval not found."),
              }),
            );

            const { call: row, won } = yield* Effect.try({
              try: () => store.decide(id, choice, actor, reason),
              catch: (e) => error(String(e)),
            });
            if (!won) return row;
            yield* changed;
            if (row.state === "running") yield* Effect.forkIn(run(row), machineScope);
            if (row.state === "refused") yield* wake(id, resultError(row.reason));
            return store.get(id);
          },
          Effect.uninterruptible,
          Effect.mapError((e) => error(e.message)),
        ),
      };
      yield* Stream.suspend(() => threads.streamDomainEvents).pipe(
        Stream.runForEach((event) =>
          event.type === "run.updated" && ended.has(event.payload.status)
            ? runEndedTurns(event.threadId, event.payload.id).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("A call kept for a turn's end could not run", cause),
                ),
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Calls kept for a turn's end stopped", cause),
        ),
        Effect.forkScoped,
      );
      // Turns that ended while the Hub was down.
      yield* runEndedTurns().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A call kept for a turn's end could not run", cause),
        ),
        Effect.forkScoped,
      );
      const turns = yield* activity.changes;
      yield* Effect.gen(function* () {
        const { active, threadId } = yield* PubSub.take(turns);
        if (active) return;
        for (const row of store.list(threadId)) {
          if (
            row.state !== "pending" ||
            ((yield* activity.active(threadId)) && (yield* current(row)))
          )
            continue;
          store.expire(row.id);
          yield* wake(row.id, resultError("The original turn has ended."));
        }
        yield* changed;
      }).pipe(Effect.forever, Effect.forkScoped);
      // A single timer follows the oldest pending row, including rows recovered at startup.
      yield* machine.updates.pipe(
        Stream.switchMap(() =>
          Stream.fromEffect(
            Effect.gen(function* () {
              for (const id of waiting.keys()) {
                const row = store.get(id);
                if (row.state === "expired") yield* wake(id, expired(row));
              }
              const first = store.pending()[0];
              if (!first) return yield* Effect.never;
              yield* Effect.sleep(Math.max(0, first.expiresAt - (yield* Clock.currentTimeMillis)));
              yield* changed;
            }),
          ),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      machines.set(env, machine);
      yield* Effect.addFinalizer(() => Effect.sync(() => machines.delete(env)));
    }),
  ).pipe(Layer.provide(mcp.layer));

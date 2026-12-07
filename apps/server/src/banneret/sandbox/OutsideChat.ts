// @effect-diagnostics nodeBuiltinImport:off -- hostname and UUID are local thread metadata.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import {
  CommandId,
  ThreadId,
  type OutsideChatAction,
  type OutsideChatState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import {
  isOutsideThread,
  outsideChatEnabled,
  outsideCwd,
  outsideThreadPrefix,
  outsideUnavailable,
  readOutsideBinding,
  writeOutsideBinding,
  type OutsideBinding,
} from "./OutsideThread.ts";

const connections = new Map<ThreadId, "connected" | "disconnected">();
const transport = Semaphore.makeUnsafe(1);

const bounded = (limit: number) => Schema.String.check(Schema.isMaxLength(limit));
const path = bounded(1024);
export const OutsideRead = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["list", "read"]), path }),
  Schema.Struct({ kind: Schema.Literal("search"), path, query: bounded(512) }),
]);
export const OutsideWrite = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("command"), command: bounded(4096) }),
  Schema.Struct({ kind: Schema.Literal("write"), path, content: bounded(6000) }),
  Schema.Struct({
    kind: Schema.Literal("edit"),
    path,
    find: bounded(2048),
    replace: bounded(4000),
  }),
]);
const isWrite = Schema.is(OutsideWrite);
type Operation = typeof OutsideRead.Type | typeof OutsideWrite.Type;

const connect = Effect.fn("SandboxOutsideChat.connect")(function* (
  relayOrigin: string,
  bookingId: string,
  operation?: Operation,
  expectedMachine?: string,
) {
  const enrolment = yield* BanneretEnrolment;
  const relay = yield* enrolment.relay(relayOrigin);
  if (!relay?.connectSandbox) return yield* outsideUnavailable();
  return yield* transport.withPermits(1)(
    relay.connectSandbox(
      bookingId,
      operation === undefined ? undefined : JSON.stringify(operation),
      expectedMachine,
    ),
  );
});

const refresh = Effect.fn("SandboxOutsideChat.refresh")(function* (
  id: ThreadId,
  binding: OutsideBinding,
) {
  const probe = yield* Effect.result(connect(binding.relayOrigin, binding.bookingId));
  const state =
    probe._tag === "Success" && probe.success.sandboxMachineId === binding.sandboxMachineId
      ? "connected"
      : "disconnected";
  connections.set(id, state);
  return state;
});

export const sandboxChatHandler = (person: Effect.Effect<boolean>) =>
  Effect.fn("SandboxOutsideChat.rpc")(function* (
    input: OutsideChatAction,
  ): Effect.fn.Return<
    OutsideChatState,
    ReturnType<typeof outsideUnavailable>,
    BanneretEnrolment | ServerConfig | ThreadManagementService | ProviderRegistry
  > {
    if (!(yield* outsideChatEnabled())) return { state: "unavailable" };
    if (input.kind === "available") return { state: (yield* person) ? "available" : "unavailable" };
    const { stateDir } = yield* ServerConfig;
    if (input.kind !== "start") {
      if (!isOutsideThread(input.threadId)) return { state: "unavailable" };
      const binding = yield* readOutsideBinding(stateDir, input.threadId);
      const state = (yield* person)
        ? yield* refresh(input.threadId, binding)
        : (connections.get(input.threadId) ?? "disconnected");
      return {
        state,
        threadId: input.threadId,
        machine: binding.machine,
        sandbox: binding.sandboxMachineId,
      };
    }
    if (!(yield* person)) return yield* outsideUnavailable();
    const provider = (yield* (yield* ProviderRegistry).getProviders).find(
      (candidate) =>
        candidate.driver === "claudeAgent" &&
        candidate.enabled &&
        candidate.installed &&
        candidate.models.length > 0,
    );
    const model = provider?.models.find((candidate) => candidate.isDefault) ?? provider?.models[0];
    if (!provider || !model) return yield* outsideUnavailable();
    const connection = yield* connect(input.relayOrigin, input.bookingId);
    const id = ThreadId.make(outsideThreadPrefix + NodeCrypto.randomUUID());
    const machine = NodeOS.hostname();
    yield* writeOutsideBinding(stateDir, id, {
      relayOrigin: input.relayOrigin,
      bookingId: input.bookingId,
      sandboxMachineId: connection.sandboxMachineId,
      machine,
    });
    yield* (yield* ThreadManagementService)
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-" + id),
        threadId: id,
        projectId: input.projectId,
        title: "Outside sandbox",
        modelSelection: { instanceId: provider.instanceId, model: model.slug },
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: outsideCwd(stateDir, id),
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.mapError(outsideUnavailable));
    connections.set(id, "connected");
    return { state: "connected", threadId: id, machine, sandbox: connection.sandboxMachineId };
  });

export const callOutsideTool = Effect.fn("SandboxOutsideChat.tool")(function* (
  id: ThreadId,
  operation: Operation,
) {
  if (!isOutsideThread(id) || !(yield* outsideChatEnabled())) return yield* outsideUnavailable();
  const binding = yield* readOutsideBinding((yield* ServerConfig).stateDir, id);
  const thread = yield* (yield* ThreadManagementService)
    .getThreadShell(id)
    .pipe(Effect.mapError(outsideUnavailable));
  if (!thread?.activeRunId || (isWrite(operation) && thread.interactionMode === "plan")) {
    return yield* outsideUnavailable();
  }
  const response = yield* Effect.result(
    connect(binding.relayOrigin, binding.bookingId, operation, binding.sandboxMachineId),
  );
  if (
    response._tag === "Failure" ||
    response.success.sandboxMachineId !== binding.sandboxMachineId ||
    !response.success.tool
  ) {
    connections.set(id, "disconnected");
    return { ok: false, output: "Connection lost. Reconnect before sending a new tool request." };
  }
  connections.set(id, "connected");
  return response.success.tool;
});

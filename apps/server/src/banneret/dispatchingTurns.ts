// Banneret Hub: only an MCP call from the sender thread records which turn sent a message.
// The record lasts for the process lifetime and carries no person authority.
import type { MessageId, OrchestrationV2ServerCommand, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";

const sendingRun = Context.Reference<RunId | null>("banneret/SendingRun", {
  defaultValue: () => null,
});
export const fromSendingRun = (runId: RunId | null | undefined) =>
  Effect.provideService(sendingRun, runId ?? null);

const LIMIT = 10_000;
const turns = new Map<string, RunId>();
const key = (threadId: ThreadId, messageId: MessageId) => `${threadId}\n${messageId}`;

export const rememberDispatchingTurn = (threadId: ThreadId, messageId: MessageId, run: RunId) => {
  const dispatch = key(threadId, messageId);
  if (turns.has(dispatch)) return;
  turns.set(dispatch, run);
  if (turns.size > LIMIT) turns.delete(turns.keys().next().value!);
};

/** The sender's turn that sent message `messageId` to `threadId`, when this process recorded it. */
export const dispatchingTurn = (threadId: ThreadId, messageId: MessageId) =>
  turns.get(key(threadId, messageId));

const sent = (command: OrchestrationV2ServerCommand) =>
  command.type === "message.dispatch" && command.senderThreadId !== undefined
    ? { sender: command.senderThreadId, threadId: command.threadId, messageId: command.messageId }
    : command.type === "thread.create" && command.initialMessage?.senderThreadId !== undefined
      ? {
          sender: command.initialMessage.senderThreadId,
          threadId: command.threadId,
          messageId: command.initialMessage.messageId,
        }
      : undefined;

/** Capture the sending run before execution and record it only when a new message was accepted. */
export const sendWithDispatchingTurn = Effect.fn("Banneret.recordDispatchingTurn")(function* <
  A,
  E,
  R,
  ReadError,
>(
  command: OrchestrationV2ServerCommand,
  getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly activeRunId: RunId | null } | null | undefined, ReadError>,
  operation: Effect.Effect<A, E, R>,
) {
  const message = sent(command);
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  let run: RunId | null | undefined;
  if (message && scope?.thread?.threadId === message.sender) {
    run = yield* sendingRun;
    // A self-send must name the run the MCP handler saw before any preparation or dispatch.
    if (!run && message.sender !== message.threadId)
      run = (yield* getThreadShell(message.sender).pipe(Effect.orElseSucceed(() => undefined)))
        ?.activeRunId;
  }
  const result = yield* operation;
  if (
    message &&
    run &&
    typeof result === "object" &&
    result !== null &&
    "storedEvents" in result &&
    Array.isArray(result.storedEvents) &&
    (!("replayed" in result) || result.replayed !== true)
  )
    rememberDispatchingTurn(message.threadId, message.messageId, run);
  return result;
});

// Banneret Hub: only an MCP call from the sender thread records which turn sent a message.
// The record lasts for the process lifetime and carries no person authority.
import type { MessageId, OrchestrationV2ServerCommand, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";

const LIMIT = 10_000;
const turns = new Map<string, RunId>();
const key = (threadId: ThreadId, messageId: MessageId) => `${threadId}\n${messageId}`;

export const rememberDispatchingTurn = (threadId: ThreadId, messageId: MessageId, run: RunId) => {
  turns.delete(key(threadId, messageId));
  turns.set(key(threadId, messageId), run);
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

/** Records the calling turn of an agent's send, before the command runs. */
export const recordDispatchingTurn = Effect.fn("Banneret.recordDispatchingTurn")(function* <E>(
  command: OrchestrationV2ServerCommand,
  getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly activeRunId: RunId | null } | null | undefined, E>,
) {
  const message = sent(command);
  if (!message) return;
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  if (scope?.thread?.threadId !== message.sender) return;
  const run = (yield* getThreadShell(message.sender).pipe(Effect.orElseSucceed(() => undefined)))
    ?.activeRunId;
  if (run) rememberDispatchingTurn(message.threadId, message.messageId, run);
});

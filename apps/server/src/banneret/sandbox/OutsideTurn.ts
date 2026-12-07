import {
  EnvironmentAuthorizationError,
  AuthOrchestrationOperateScope,
  type MessageId,
  type OrchestrationV2Command,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { activeRun } from "../chat/AnswerTurn.ts";
import { isOutsideThread, outsideUnavailable } from "./OutsideThread.ts";
import type { ThreadManagementServiceShape } from "../../orchestration-v2/ThreadManagementService.ts";

const verifiedMessages = new Set<string>();
const key = (thread: ThreadId, message: MessageId) => JSON.stringify([thread, message]);

export const guardOutsideDispatch = Effect.fn("SandboxOutsideTurn.dispatch")(function* (
  command: OrchestrationV2Command,
  person: Effect.Effect<boolean>,
) {
  // A queued edit or steering command must not change a person's authorized message.
  if (
    !("threadId" in command) ||
    typeof command.threadId !== "string" ||
    !isOutsideThread(command.threadId)
  )
    return;
  if (!(yield* person))
    return yield* new EnvironmentAuthorizationError({
      message: "Only a confirmed person can send to or change an outside chat.",
      requiredScope: AuthOrchestrationOperateScope,
    });
  if (
    command.type === "message.dispatch" &&
    !command.senderThreadId &&
    !command.linkedSender &&
    !command.scheduledTaskId &&
    !command.guestMessageId
  ) {
    verifiedMessages.add(key(command.threadId, command.messageId));
    if (verifiedMessages.size > 4096)
      verifiedMessages.delete(verifiedMessages.values().next().value!);
  }
});

export const requireOutsidePersonTurn = Effect.fn("SandboxOutsideTurn.require")(function* (
  threads: Pick<
    ThreadManagementServiceShape,
    "getThreadShell" | "getThreadRecords" | "getMessagesById"
  >,
  id: ThreadId,
) {
  const run = yield* activeRun(threads, id).pipe(Effect.mapError(outsideUnavailable));
  if (!run || !verifiedMessages.has(key(id, run.userMessageId))) return yield* outsideUnavailable();
  const messages = yield* threads
    .getMessagesById(id, [run.userMessageId])
    .pipe(Effect.mapError(outsideUnavailable));
  const message = messages.get(run.userMessageId);
  if (
    !message ||
    message.createdBy !== "user" ||
    message.senderThreadId ||
    message.linkedSender ||
    message.scheduledTaskId ||
    message.idleCompaction ||
    message.workflowScript ||
    message.notification
  )
    return yield* outsideUnavailable();
  return run.id;
});

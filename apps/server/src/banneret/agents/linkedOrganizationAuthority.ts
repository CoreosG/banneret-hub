import { isDelegatedAppThread, type RunId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { answeringAsk } from "../chat/AnswerTurn.ts";
import { isLaneWake, isRecipeRunThread } from "../chat/LaneWake.ts";
import { dispatchingTurn } from "../dispatchingTurns.ts";
import { isLinkedThread } from "../linkedThread.ts";
import { personStartedTurn } from "../plugins/threadSettings.ts";
import { effectiveWorkAuthor } from "../workAuthority.ts";

type Threads = Pick<
  ThreadManagementService["Service"],
  "getThreadRecords" | "getThreadShell" | "getMessagesById"
>;

/** A MAIN can continue its own work. An untrusted or linked opening cannot acquire a signing chain. */
export const maySignLinkedOrganization = Effect.fn("BanneretLinkedOrganization.maySign")(function* (
  threads: Threads,
  threadId: ThreadId,
  initial: RunId,
) {
  const shell = yield* threads.getThreadShell(threadId);
  if (
    !shell ||
    isLinkedThread(shell) ||
    isDelegatedAppThread(shell) ||
    isRecipeRunThread(threadId) ||
    threadId.startsWith("review-")
  )
    return false;
  let runId: RunId | undefined = initial;
  for (let hops = 0; runId && hops <= 3; hops++) {
    const records = yield* threads.getThreadRecords(threadId, ["runs", "messages"], {
      runIds: [runId],
      messageRunIds: [runId],
      messageRoles: ["user"],
    });
    if (records.thread?.guestShare || records.messages.some((message) => message.context?.guest))
      return false;
    const messageId = records.runs.find((run) => run.id === runId)?.userMessageId;
    if (
      !messageId ||
      messageId.startsWith("chat-") ||
      answeringAsk(messageId) ||
      isLaneWake(messageId)
    )
      return false;
    const message = (yield* threads.getMessagesById(threadId, [messageId])).get(messageId);
    if (!message || message.linkedSender) return false;
    if (message.senderThreadId === undefined)
      return yield* personStartedTurn(threads, threadId, runId);
    if (
      message.senderThreadId !== threadId ||
      (yield* effectiveWorkAuthor(threadId, runId)) === "agent"
    )
      return false;
    runId = dispatchingTurn(threadId, messageId);
  }
  return false;
});

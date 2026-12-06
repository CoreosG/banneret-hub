// Banneret Hub: Continue on a hand-off that landed unassigned. The continuation prompt was held back with
// the thread (HeldContinuations.ts); once a person has assigned the thread, this sends it, once, as the
// message the move would have started the thread with.
import {
  BANNERET_WORKSPACES_WS_METHODS,
  CommandId,
  MessageId,
  ScratchOwnersRepairError,
  type ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { restoreContinuation, takeContinuation } from "./HeldContinuations.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";

const refuse = (message: string) => new ScratchOwnersRepairError({ message });

const continueHeld = Effect.fn("Banneret.continueHeldHandoff")(function* (threadId: ThreadId) {
  const owners = yield* readScratchOwners.pipe(
    Effect.mapError(() => refuse("This machine could not read who owns the thread.")),
  );
  // Still unassigned: nobody has vouched for the sender, so the prompt stays held.
  if (owners[threadId] === UNASSIGNED_SCRATCH_OWNER)
    return yield* refuse("Assign this thread to a workspace first.");
  const entry = yield* takeContinuation(threadId).pipe(
    Effect.mapError(() => refuse("This machine could not read the held message.")),
  );
  if (entry === undefined) return { sent: false };
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (shell === null) return { sent: false };
  yield* (
    threads
      .sendToThread({
        threadId,
        projectId: shell.projectId,
        commandId: CommandId.make(`continue-held-handoff-${threadId}`),
        messageId: MessageId.make(`continue-held-handoff-${threadId}`),
        text: entry.prompt,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      })
      // A send that did not happen leaves the prompt held, so Continue can be tried again.
      .pipe(
        Effect.tapError(() => restoreContinuation(threadId, entry).pipe(Effect.ignore)),
        Effect.mapError(() => refuse("The thread could not take the message. Try Continue again.")),
      )
  );
  return { sent: true };
});

/** `person`: whether the calling session is a person's; an agent never continues a hand-off. */
export const scratchContinueRpcHandlers = (person: Effect.Effect<boolean>) => ({
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue]: (input: {
    readonly threadId: ThreadId;
  }) =>
    Effect.flatMap(person, (is) =>
      is
        ? continueHeld(input.threadId)
        : Effect.fail(refuse("Only a person can continue a hand-off, from the Hub.")),
    ),
});

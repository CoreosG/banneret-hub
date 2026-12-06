// Banneret Hub: Continue on a hand-off that landed unassigned. Once the person has assigned the thread and
// read the message (HeldContinuations.ts), it is sent once, as the sending machine's own text: no Auto tool
// permission applies to its turn, and the agent asks as for any message from another machine.
import {
  BANNERET_WORKSPACES_WS_METHODS,
  CommandId,
  EnvironmentId,
  MessageId,
  ScratchOwnersRepairError,
  ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  continuationDigest,
  type HeldContinuation,
  markSending,
  peekContinuation,
  removeContinuation,
} from "./HeldContinuations.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";

const isRepairError = Schema.is(ScratchOwnersRepairError);
const refuse = (message: string) => new ScratchOwnersRepairError({ message });

/** Sends a released message to its thread. The ids are fixed, so a repeat send is the same send. */
const send = Effect.fn("Banneret.sendHeldContinuation")(function* (
  threadId: ThreadId,
  entry: HeldContinuation,
) {
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  // The thread is looked up first: a thread that is gone has nothing to send to, and nothing is kept for it.
  if (shell === null) {
    yield* removeContinuation(threadId);
    return false;
  }
  yield* threads
    .sendToThread({
      threadId,
      projectId: shell.projectId,
      commandId: CommandId.make(`continue-held-handoff-${threadId}`),
      messageId: MessageId.make(`continue-held-handoff-${threadId}`),
      // The sender is the other machine's thread, so the turn is not one the person started.
      linkedSender: {
        environmentId: EnvironmentId.make(entry.from.environmentId),
        threadId: ThreadId.make(entry.from.threadId),
        title: entry.title,
      },
      text: entry.prompt,
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    })
    .pipe(
      Effect.mapError(() => refuse("The thread could not take the message. Try Continue again.")),
    );
  // Removed only after the thread has it. A crash before this line leaves `sending`, and the repeat is a replay.
  yield* removeContinuation(threadId);
  return true;
});

const assigned = Effect.fn("Banneret.heldThreadAssigned")(function* (threadId: ThreadId) {
  const owners = yield* readScratchOwners.pipe(
    Effect.mapError(() => refuse("This machine could not read who owns the thread.")),
  );
  return owners[threadId] !== UNASSIGNED_SCRATCH_OWNER;
});

const continueHeld = Effect.fn("Banneret.continueHeldHandoff")(function* (
  threadId: ThreadId,
  digest: string,
) {
  // Still unassigned: nobody has vouched for the sender, so the prompt stays held.
  if (!(yield* assigned(threadId)))
    return yield* refuse("Assign this thread to a workspace first.");
  const entry = yield* peekContinuation(threadId);
  if (entry === undefined) return { sent: false };
  // Only the message the person was shown is released.
  if (continuationDigest(entry.prompt) !== digest)
    return yield* refuse(
      "The message changed since you read it. Read it again before you continue.",
    );
  if (entry.state === "held")
    yield* markSending(threadId, digest).pipe(
      Effect.mapError(() => refuse("This machine could not record the release.")),
    );
  return { sent: yield* send(threadId, entry) };
});

/**
 * What waits for an assigned thread, for the Continue card in the thread. A message the person already
 * released, whose send did not finish (a crash, a refused send), is finished here once, exactly as it was
 * released; what it returns is then null.
 */
const heldOf = Effect.fn("Banneret.heldContinuationOf")(function* (threadId: ThreadId) {
  if (!(yield* assigned(threadId))) return { held: null };
  const entry = yield* peekContinuation(threadId);
  if (entry === undefined) return { held: null };
  if (entry.state === "sending") {
    if (entry.released === continuationDigest(entry.prompt))
      yield* send(threadId, entry).pipe(Effect.ignore);
    return { held: null };
  }
  return { held: { threadId, title: entry.title, prompt: entry.prompt } };
});

/** `person`: whether the calling session is a person's; an agent never continues a hand-off. */
export const scratchContinueRpcHandlers = (person: Effect.Effect<boolean>) => {
  // Whatever goes wrong reading or writing the held message is one refusal in words, never a raw failure.
  const onlyPerson = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(person, (is): Effect.Effect<A, ScratchOwnersRepairError, R> =>
      is
        ? effect.pipe(
            Effect.mapError((error) =>
              isRepairError(error)
                ? error
                : refuse("This machine could not read or write the held message."),
            ),
          )
        : Effect.fail(refuse("Only a person can continue a hand-off, from the Hub.")),
    );
  return {
    [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue]: (input: {
      readonly threadId: ThreadId;
      readonly digest: string;
    }) => onlyPerson(continueHeld(input.threadId, input.digest)),
    [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersHeld]: (input: { readonly threadId: ThreadId }) =>
      onlyPerson(heldOf(input.threadId)),
  };
};

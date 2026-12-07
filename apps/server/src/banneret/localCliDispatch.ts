import type { OrchestrationV2ServerCommand, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class LocalCliDispatchRefused extends Schema.TaggedError<LocalCliDispatchRefused>()(
  "LocalCliDispatchRefused",
  {},
) {
  override get message(): string {
    return "The thread is no longer available to the local CLI.";
  }
}

export const LocalCliSendDispatch = Context.Reference<
  { readonly target: ThreadId; readonly recheck: Effect.Effect<boolean> } | undefined
>("banneret/LocalCliSendDispatch", { defaultValue: () => undefined });

/** Recheck after worktree restoration and under the thread's write lock. */
export const authorizeLocalCliDispatch = Effect.fn("Banneret.authorizeLocalCliDispatch")(function* (
  command: OrchestrationV2ServerCommand,
) {
  if (command.type !== "message.dispatch") return;
  const send = yield* LocalCliSendDispatch;
  if (send && (send.target !== command.threadId || !(yield* send.recheck)))
    return yield* new LocalCliDispatchRefused({});
});

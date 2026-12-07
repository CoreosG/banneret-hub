import type { OrchestrationV2ConversationMessage, OrchestrationV2Run } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { effectiveWorkAuthor, openWorkAuthority } from "./workAuthority.ts";

export { guardSandboxTurnStart } from "./sandbox/control.ts";

export const providerPromptAuthority = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isSome(database)) {
    yield* openWorkAuthority().pipe(Effect.provideService(SqlClient.SqlClient, database.value));
  }
  return Effect.fn("Banneret.providerPromptAuthority")(function* (
    run: Pick<OrchestrationV2Run, "threadId" | "id">,
    message: Pick<
      OrchestrationV2ConversationMessage,
      "linkedSender" | "senderThreadId" | "personVerified" | "context"
    >,
  ) {
    if (
      Option.isNone(database) ||
      message.linkedSender ||
      (message.senderThreadId !== undefined && message.personVerified !== true) ||
      message.context?.guest
    )
      return false;
    return (
      (yield* effectiveWorkAuthor(run.threadId, run.id).pipe(
        Effect.provideService(SqlClient.SqlClient, database.value),
        Effect.orElseSucceed(() => "agent" as const),
      )) !== "agent"
    );
  });
});

import { TaskLeaseError, type CallApproval, type ThreadId } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { approvalMachine } from "./approvals.ts";
import { callApprovalLocator } from "../NeedsLocatorOf.ts";
import type { Choice } from "./approvalStore.ts";
const machine = Effect.gen(function* () {
  return yield* approvalMachine(yield* (yield* ServerEnvironment).getEnvironmentId);
});
// These fields are safe to send to the approval card. The saved MCP transport stays on the server.
function card(
  {
    id,
    threadId,
    threadTitle,
    turn,
    source,
    name,
    args,
    sensitive,
    allowAlways,
    expiresAt,
    state,
    actor,
    reason,
  }: CallApproval,
  environmentId: string,
): CallApproval {
  return {
    locator: callApprovalLocator(environmentId, { id, threadId }),
    id,
    threadId,
    threadTitle,
    turn,
    source,
    name,
    args,
    sensitive,
    allowAlways,
    expiresAt,
    state,
    actor,
    reason,
  };
}
const environmentId = Effect.flatMap(
  ServerEnvironment,
  (environment) => environment.getEnvironmentId,
);
const failure = (e: Error) => new TaskLeaseError({ reason: "failed", detail: e.message });
export const approvalHandlers = (actor: Effect.Effect<string>, person: Effect.Effect<boolean>) => ({
  "plugins.approvals": ({ threadId }: { threadId?: ThreadId | undefined }) =>
    Stream.unwrap(
      machine.pipe(
        Effect.map((m) =>
          m.updates.pipe(
            Stream.mapEffect(() =>
              Effect.zipWith(m.list(threadId), environmentId, (rows, env) =>
                rows.map((row) => card(row, env)),
              ),
            ),
          ),
        ),
      ),
    ).pipe(Stream.mapError(failure)),
  "plugins.decide": Effect.fn(function* ({
    id,
    choice,
    reason,
  }: {
    id: string;
    choice: Choice;
    reason: string;
  }) {
    if (!(yield* person))
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "Only a confirmed device of the person can decide an approval.",
      });
    return card(
      yield* (yield* machine).decide(id, choice, yield* actor, reason),
      yield* environmentId,
    );
  }, Effect.mapError(failure)),
});

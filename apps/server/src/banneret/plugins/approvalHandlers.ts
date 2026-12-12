import {
  hasWorkspacePolicy,
  resolveWorkspacePolicy,
  workspacePolicyChanges,
  WorkspacePolicyContext,
} from "../workspacePolicy.ts";
import { TaskLeaseError, type CallApproval, ThreadId } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { scopedNeedsThreads } from "../NeedsWorkspace.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { approvalMachine } from "./approvals.ts";
import { callApprovalLocator } from "../NeedsLocatorOf.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "../deviceConfirmationRefusal.ts";
import type { Choice } from "./approvalStore.ts";
const machine = Effect.gen(function* () {
  return yield* approvalMachine(yield* environmentId);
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
    created,
    expires,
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
    created,
    ...(expires !== undefined && { expires }),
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
const waitingCards = (
  input: { threadId: ThreadId } | { workspaceId: string },
  person: Effect.Effect<boolean>,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const env = yield* environmentId;
      const m = yield* machine;
      if ("threadId" in input)
        return m.updates.pipe(
          Stream.mapEffect(() => m.list(input.threadId)),
          Stream.map((rows) =>
            rows.filter((row) => row.source !== "banneret-background").map((row) => card(row, env)),
          ),
        );
      const events = (yield* OrchestratorV2).streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "thread.metadata-updated" ||
            event.type === "thread.archived" ||
            event.type === "thread.unarchived" ||
            event.type === "thread.deleted",
        ),
        Stream.catch(() => Stream.empty),
      );
      return Stream.merge(m.updates, events).pipe(
        Stream.mapEffect(() =>
          Effect.gen(function* () {
            const rows = yield* m.list();
            if (rows.length === 0) return [];
            const threads = yield* scopedNeedsThreads(input.workspaceId, [
              ...new Set(rows.map((row) => ThreadId.make(row.threadId))),
            ]);
            const maySeeBackground = input.workspaceId === PERSONAL_KEY && (yield* person);
            return rows
              .filter((row) =>
                row.source === "banneret-background"
                  ? maySeeBackground
                  : threads.has(ThreadId.make(row.threadId)),
              )
              .map((row) => card(row, env));
          }),
        ),
      );
    }),
  );
export const approvalHandlers = (actor: Effect.Effect<string>, person: Effect.Effect<boolean>) => ({
  // An admin may turn the first safeguard on, or the last one off, while this stays open. With none on,
  // the list holds only the cards that always ask, and a machine without approvals has none.
  "plugins.approvals": (input: { threadId: ThreadId } | { workspaceId: string }) =>
    workspacePolicyChanges.pipe(
      Stream.mapEffect(() => hasWorkspacePolicy),
      Stream.changes,
      Stream.switchMap((on) =>
        on
          ? waitingCards(input, person)
          : waitingCards(input, person).pipe(
              Stream.catch(() => Stream.succeed<CallApproval[]>([])),
            ),
      ),
      Stream.mapError(failure),
    ),
  "plugins.decide": Effect.fn(function* ({
    id,
    choice,
    reason,
  }: {
    id: string;
    choice: Choice;
    reason: string;
  }) {
    const noApproval = new TaskLeaseError({
      reason: "refused",
      detail: "No approval is required.",
    });
    const m = yield* machine.pipe(Effect.orElseSucceed(() => undefined));
    const always = m?.alwaysAsks(id) === true;
    if (!always && !(yield* hasWorkspacePolicy)) return yield* noApproval;
    const target = m && (yield* m.target(id));
    if (!m || !target || (!always && !(yield* resolveWorkspacePolicy("approvals", target))))
      return yield* noApproval;
    const { sessionId: _originalCaller, ...destination } = target;
    if (!(yield* person.pipe(Effect.provideService(WorkspacePolicyContext, destination))))
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: deviceConfirmationRefusal(yield* localMachineLabel).message,
      });
    const row = yield* m.decide(id, choice, yield* actor, reason);
    return card(yield* m.awaitOutcome(row), yield* environmentId);
  }, Effect.mapError(failure)),
});

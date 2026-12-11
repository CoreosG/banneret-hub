import { approvalWaitMs, toolAsksFirst, type WorkspacePolicyTarget } from "./workspacePolicy.ts";
// @effect-diagnostics nodeBuiltinImport:off - A fresh approval has a unique, opaque card ID.
import * as NodeCrypto from "node:crypto";
import { type EnvironmentId, type SafeguardedTool, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type DispatchSurface,
  knownDispatch,
  payloadHash,
  sensitiveAction,
} from "./sensitiveActions.ts";

const encodeKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
);
export const sensitiveCardKey = (...parts: readonly (string | number)[]) => encodeKey(parts);
export const approvalTimeoutMessage = (waitMs: number) =>
  `Waiting for approval timed out after ${Math.round(waitMs / 60_000)} minutes.`;

export const makeSensitiveCompletion = Effect.gen(function* () {
  const result = yield* Deferred.make<string | null>();
  const finish = (failure: string | null) => Deferred.succeed(result, failure).pipe(Effect.asVoid);
  return {
    completion: Deferred.await(result),
    finish,
    observe:
      <A>(failureOf: (value: A) => string | null) =>
      <Value extends A, E, R>(execution: Effect.Effect<Value, E, R>) =>
        execution.pipe(
          Effect.onExit((exit) =>
            finish(
              Exit.isSuccess(exit)
                ? failureOf(exit.value)
                : Option.match(Cause.findErrorOption(exit.cause), {
                    onSome: (failure) =>
                      failure instanceof Error ? failure.message : "The approved call failed.",
                    onNone: () => "The call ended before returning a result.",
                  }),
            ),
          ),
        ),
  };
});

class ApprovalWaitTimedOut extends Schema.TaggedError<ApprovalWaitTimedOut>()(
  "ApprovalWaitTimedOut",
  { waitMs: Schema.Number },
) {
  override get message() {
    return approvalTimeoutMessage(this.waitMs);
  }
}

export interface SensitiveCard {
  readonly key: string;
  readonly policyTarget?: WorkspacePolicyTarget;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly target: Readonly<Record<string, unknown>>;
  readonly run?: string;
  readonly approve: Effect.Effect<boolean>;
  readonly refuse?: Effect.Effect<void>;
  readonly surface?: DispatchSurface;
  readonly title?: string;
  readonly standalone?: true;
  readonly stillCurrent?: Effect.Effect<boolean>;
  readonly completion?: Effect.Effect<string | null>;
  readonly waitEnded?: Effect.Effect<string>;
  readonly waitMs?: number;
  readonly tool?: SafeguardedTool;
  /** Asks even where no safeguard does: only a person may choose this. */
  readonly always?: true;
}

type OpenCard = (card: SensitiveCard) => Effect.Effect<boolean>;
const machines = new Map<EnvironmentId, OpenCard>();

export const registerSensitiveCards = (environmentId: EnvironmentId, open: OpenCard) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      machines.set(environmentId, open);
    }),
    () =>
      Effect.sync(() => {
        if (machines.get(environmentId) === open) machines.delete(environmentId);
      }),
  );

export const raiseSensitiveCard = Effect.fn("Banneret.dispatchSensitiveCard")(function* (
  environmentId: EnvironmentId,
  card: SensitiveCard,
) {
  const surface = card.surface ?? "local";
  if (
    !knownDispatch(surface, card.name) ||
    !sensitiveAction({ surface, name: card.name, args: card.target })
  )
    return false;
  const target = { environmentId, threadId: card.threadId };
  if (!card.always && !(yield* toolAsksFirst(card.tool ?? { tool: card.name }, target)))
    return (yield* card.stillCurrent ?? Effect.succeed(true)) && (yield* card.approve);
  const waitMs = yield* approvalWaitMs(target);
  return yield* machines.get(environmentId)?.({ ...card, waitMs }) ?? Effect.succeed(false);
});

/** Holds one dispatch while its exact snapshot is on the person's card. */
export const requestSensitiveDispatch = Effect.fn("Banneret.requestSensitiveDispatch")(function* (
  environmentId: EnvironmentId,
  action: {
    readonly surface: DispatchSurface;
    readonly name: string;
    readonly threadId?: ThreadId;
    readonly title: string;
    readonly policyTarget?: WorkspacePolicyTarget;
    readonly target: Readonly<Record<string, unknown>>;
    readonly completion?: Effect.Effect<string | null>;
    /** The list entry that decides this dispatch, when it is not the tool named `name`. */
    readonly tool?: SafeguardedTool;
    /** Asks whatever the list says: a safety limit, or the person's own setting. */
    readonly always?: true;
  },
) {
  if (action.surface !== "upstream" && !knownDispatch(action.surface, action.name)) return false;
  const target = {
    environmentId,
    ...(action.threadId && { threadId: action.threadId }),
    ...action.policyTarget,
  };
  if (!action.always && !(yield* toolAsksFirst(action.tool ?? { tool: action.name }, target)))
    return true;
  const waitMs = yield* approvalWaitMs(target);
  const decision = yield* Deferred.make<boolean, ApprovalWaitTimedOut>();
  const ended = yield* Deferred.make<string>();
  const stillCurrent = Deferred.isDone(decision).pipe(Effect.map((done) => !done));
  const id = NodeCrypto.randomUUID();
  const hash = payloadHash(action.target);
  const open = machines.get(environmentId);
  if (!open) return false;
  return yield* open({
    ...action,
    waitMs,
    threadId: action.threadId ?? ThreadId.make("approval-background"),
    ...(action.threadId === undefined ? { standalone: true } : {}),
    key: sensitiveCardKey(action.surface, action.name, hash, id),
    target: { ...action.target, payloadHash: hash },
    stillCurrent,
    waitEnded: Deferred.await(ended),
    approve: Deferred.succeed(decision, true),
    refuse: Deferred.succeed(decision, false).pipe(Effect.asVoid),
  }).pipe(
    Effect.flatMap((pending) => (pending ? Deferred.await(decision) : Effect.succeed(false))),
    Effect.timeoutOrElse({
      duration: waitMs,
      orElse: () =>
        Deferred.fail(decision, new ApprovalWaitTimedOut({ waitMs })).pipe(
          Effect.andThen(Deferred.await(decision)),
        ),
    }),
    Effect.tapError((failure) => Deferred.succeed(ended, failure.message)),
    Effect.ensuring(
      Deferred.succeed(decision, false).pipe(
        Effect.andThen(Deferred.succeed(ended, "The original action is no longer available.")),
      ),
    ),
  );
});

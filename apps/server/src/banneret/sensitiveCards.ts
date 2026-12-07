// @effect-diagnostics nodeBuiltinImport:off - A fresh approval has a unique, opaque card ID.
import * as NodeCrypto from "node:crypto";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { type DispatchSurface, payloadHash, sensitiveAction } from "./sensitiveActions.ts";

const encodeKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
);
export const sensitiveCardKey = (...parts: readonly (string | number)[]) => encodeKey(parts);

export interface SensitiveCard {
  readonly key: string;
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

export const raiseSensitiveCard = (environmentId: EnvironmentId, card: SensitiveCard) =>
  Effect.suspend(() =>
    sensitiveAction({
      ...(card.surface === undefined ? {} : { surface: card.surface }),
      name: card.name,
      args: card.target,
    })
      ? (machines.get(environmentId)?.(card) ?? Effect.succeed(false))
      : Effect.succeed(false),
  );

/** Holds one dispatch while its exact snapshot is on the person's card. */
export const requestSensitiveDispatch = Effect.fn("Banneret.requestSensitiveDispatch")(function* (
  environmentId: EnvironmentId,
  action: {
    readonly surface: DispatchSurface;
    readonly name: string;
    readonly threadId?: ThreadId;
    readonly title: string;
    readonly target: Readonly<Record<string, unknown>>;
  },
) {
  const decision = yield* Deferred.make<boolean>();
  const current = yield* Ref.make(true);
  const id = NodeCrypto.randomUUID();
  const hash = payloadHash(action.target);
  const open = machines.get(environmentId);
  if (!open) return false;
  const pending = yield* open({
    ...action,
    threadId: action.threadId ?? ThreadId.make("approval-background"),
    ...(action.threadId === undefined ? { standalone: true } : {}),
    key: sensitiveCardKey(action.surface, action.name, hash, id),
    target: { ...action.target, payloadHash: hash },
    stillCurrent: Ref.get(current),
    approve: Effect.flatMap(Ref.get(current), (live) =>
      live ? Deferred.succeed(decision, true) : Effect.succeed(false),
    ),
    refuse: Deferred.succeed(decision, false).pipe(Effect.asVoid),
  });
  if (!pending) return false;
  return yield* Deferred.await(decision).pipe(Effect.ensuring(Ref.set(current, false)));
});

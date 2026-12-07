import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { sensitiveAction } from "./sensitiveActions.ts";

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
    sensitiveAction({ name: card.name, args: card.target })
      ? (machines.get(environmentId)?.(card) ?? Effect.succeed(false))
      : Effect.succeed(false),
  );

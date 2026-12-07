import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export class EphemeralTextGeneration extends Context.Reference<boolean>(
  "banneret/EphemeralTextGeneration",
  { defaultValue: () => false },
) {}

export const retryClaudeWithSession =
  <A, E, R>(retry: Effect.Effect<A, E, R>) =>
  (result: A): Effect.Effect<A, E, R> =>
    Effect.flatMap(EphemeralTextGeneration, (ephemeral) =>
      ephemeral ? Effect.succeed(result) : retry,
    );

// Banneret Hub: lets a caller own a log's rotation. Provider logs rotate through the fork's
// privacy store, which keeps no staging journal, so there is nothing to recover or prune.
import * as Effect from "effect/Effect";

export interface CallerRotation {
  readonly rotateFile?: Effect.Effect<void, Error> | undefined;
}

type Rotation = Record<"recover" | "rotate", Effect.Effect<boolean, Error>>;

export const withCallerRotation = (options: CallerRotation, rotation: Rotation): Rotation =>
  options.rotateFile
    ? { recover: Effect.succeed(true), rotate: options.rotateFile.pipe(Effect.as(true)) }
    : rotation;

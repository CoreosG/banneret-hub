import * as Effect from "effect/Effect";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";

export const eventSinkPrivacy = Effect.gen(function* () {
  const { normalizeEvents } = yield* makeToolActivityRedactor;
  const { onCommitted } = yield* ProviderLogCleanup;
  return { normalizeEvents, onCommitted };
});

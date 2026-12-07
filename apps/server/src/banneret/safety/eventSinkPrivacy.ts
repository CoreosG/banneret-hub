import * as Effect from "effect/Effect";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";
import { openWorkAuthority } from "../workAuthority.ts";

export const eventSinkPrivacy = Effect.gen(function* () {
  const { normalizeEvents } = yield* makeToolActivityRedactor;
  const { onCommitted } = yield* ProviderLogCleanup;
  const authority = yield* openWorkAuthority();
  const normalize = <A, E, R>(
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    normalizeEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<A, E, R>,
    options: { readonly concurrency: 1 },
  ) =>
    authority.record(events).pipe(Effect.andThen(normalizeEvents(events, normalizeEvent, options)));
  return { normalizeEvents: normalize, onCommitted, transaction: authority.transaction };
});

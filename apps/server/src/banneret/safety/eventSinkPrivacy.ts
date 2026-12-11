import type { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { McpSessionRegistry } from "../../mcp/McpSessionRegistry.ts";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import type { OrchestrationV2DomainEvent, OrchestrationV2StoredEvent } from "@t3tools/contracts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";
import { openWorkAuthority } from "../workAuthority.ts";

export const eventSinkPrivacy = Effect.fn("Banneret.eventSinkPrivacy")(function* (
  projection?: Pick<ProjectionStoreV2["Service"], "listActiveThreads" | "getThreadRecords">,
) {
  const { normalizeEvents, effects } = yield* makeToolActivityRedactor;
  const { onCommitted } = yield* ProviderLogCleanup;
  const authority = yield* openWorkAuthority();
  const credentials = yield* Effect.serviceOption(McpSessionRegistry);
  if (projection !== undefined && Option.isSome(credentials)) {
    const active = yield* projection.listActiveThreads().pipe(Effect.orDie);
    const ids = new Set(active.map(({ id }) => id));
    yield* credentials.value.revokeMatching(({ threadId }) => !ids.has(threadId));
  }
  const revokeEndedThreads = (events: ReadonlyArray<OrchestrationV2StoredEvent>) => {
    if (Option.isNone(credentials)) return Effect.void;
    const ended = new Set(
      events
        .filter(({ event }) => event.type === "thread.archived" || event.type === "thread.deleted")
        .map(({ event }) => event.threadId),
    );
    return ended.size === 0
      ? Effect.void
      : credentials.value.revokeMatching(({ threadId }) => ended.has(threadId));
  };
  const normalize = <A, E, R>(
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    normalizeEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<A, E, R>,
    options: { readonly concurrency: 1 },
  ) =>
    authority
      .record(events)
      .pipe(Effect.andThen(normalizeEvents(events, normalizeEvent, options, projection)));
  return {
    normalizeEvents: normalize,
    /** Effects as their outbox rows may hold them. */
    effects,
    onCommitted: (events: ReadonlyArray<OrchestrationV2StoredEvent>) =>
      Effect.andThen(revokeEndedThreads(events), onCommitted(events)),
    transaction: authority.transaction,
  };
});

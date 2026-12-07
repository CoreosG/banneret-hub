import { makeScratchCreation } from "../scratchCreation.ts";
import {
  chatToolHistoryInput,
  OrchestrationV2TurnItem,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LocalSecretPolicy, redactSecretFields } from "./localSecretPolicy.ts";

const isTurnItem = Schema.is(OrchestrationV2TurnItem);

export const makeToolActivityRedactor = Effect.gen(function* () {
  const secrets = yield* LocalSecretPolicy;
  const beforeCreation = yield* makeScratchCreation;
  const item = (original: OrchestrationV2TurnItem): OrchestrationV2TurnItem | undefined => {
    const input =
      original.type === "dynamic_tool"
        ? { ...original, input: chatToolHistoryInput(original.toolName, original.input) }
        : original;
    const scanners = secrets.scanners();
    if (!scanners) return;
    try {
      const safe = redactSecretFields(input, scanners);
      // The serialized form can contain matches spanning keys and values.
      if (safe === undefined || scanners.some((scanner) => scanner.has(JSON.stringify(safe))))
        return;
      if (safe === input) return input;
      // If the policy matches a discriminator or identity, the item cannot be stored safely.
      if (
        isTurnItem(safe) &&
        safe.id === input.id &&
        safe.threadId === input.threadId &&
        safe.runId === input.runId
      )
        return safe;
    } catch {
      // An unreadable provider payload is withheld.
    }
  };
  const events = (incoming: ReadonlyArray<OrchestrationV2DomainEvent>) =>
    incoming.flatMap<OrchestrationV2DomainEvent>((event) => {
      if (event.type !== "turn-item.updated") return [event];
      const safe = item(event.payload);
      return safe ? [{ ...event, payload: safe }] : [];
    });
  return {
    item,
    events,
    normalizeEvents: <A, E, R>(
      incoming: ReadonlyArray<OrchestrationV2DomainEvent>,
      normalize: (event: OrchestrationV2DomainEvent) => Effect.Effect<A, E, R>,
      options: { readonly concurrency: 1 },
    ) =>
      beforeCreation(incoming).pipe(
        Effect.andThen(Effect.forEach(events(incoming), normalize, options)),
      ),
  };
});

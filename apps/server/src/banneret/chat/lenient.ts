import {
  lenientAsks,
  lenientChanges,
  lenientDeliveries,
  lenientThread,
  type LenientPage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The relay's page is not the shape this Hub reads: its own fields, not one of its items. */
export class ChatPageError extends Schema.TaggedError<ChatPageError>()("ChatPageError", {
  message: Schema.String,
}) {}

// A stored item the Hub cannot read (an ask saved in an older shape) is left out of its page, so the
// other items are still served. Each bad item is logged once. The page's own fields must still decode.
const lenient =
  <P>(read: (body: unknown) => LenientPage<P>, what: string) =>
  (body: unknown): Effect.Effect<LenientPage<P>, ChatPageError> =>
    Effect.try({
      try: () => read(body),
      catch: (cause) =>
        new ChatPageError({ message: cause instanceof Error ? cause.message : String(cause) }),
    }).pipe(
      Effect.tap((result) =>
        result.fresh.length
          ? Effect.logWarning(`Left out ${what} this Hub cannot read: ${result.fresh.join(", ")}`)
          : Effect.void,
      ),
    );

export const readAsks = lenient(lenientAsks, "asks");
export const readThread = lenient(lenientThread, "thread messages");
export const readDeliveries = lenient(lenientDeliveries, "deliveries");
export const readChanges = lenient(lenientChanges, "changes");

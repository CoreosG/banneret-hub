import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

/** A tool listing checks each candidate. Share its common reads for this request only. */
export const oncePerToolList = <A, E, Args extends ReadonlyArray<unknown>>(
  read: (...args: Args) => Effect.Effect<A, E>,
) => {
  const requests = new WeakMap<HttpServerRequest.HttpServerRequest, Effect.Effect<A, E>>();
  return Effect.fnUntraced(function* (method: string, ...args: Args) {
    const request = Option.getOrUndefined(
      yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    );
    if (method !== "tools/list" || request === undefined) return yield* read(...args);
    const cached = requests.get(request);
    if (cached !== undefined) return yield* cached;
    const next = yield* Effect.cached(Effect.suspend(() => read(...args)));
    requests.set(request, next);
    return yield* next;
  });
};

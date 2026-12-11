// Banneret Hub: an HTTP call carries the server's own services, and they win over the ones a tool
// was registered with. A Hub override is therefore provided to each call as well; without that, code
// that fetches the service during a call gets the unscoped one.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";

/** The overrides a registration's calls see, put over their own services by `advertisingServer`. */
export const CallOverrides = Context.Reference<Context.Context<never>>("banneret/CallOverrides", {
  defaultValue: () => Context.empty(),
});

/** Provides `overrides` to the tools registered with it, and to every call of them. */
export const overridingCalls = <A, E, R>(overrides: Layer.Layer<A, E, R>) =>
  Layer.flatMap(overrides, (provided) =>
    Layer.effectContext(
      Effect.map(CallOverrides, (outer) =>
        Context.add(provided, CallOverrides, Context.merge(outer, provided)),
      ),
    ),
  );

/**
 * Runs `effect` with no calling agent in scope, so the scoped services show it the whole machine.
 * For the Hub's own bookkeeping, where a thread hidden from the caller must not read as gone.
 */
export const asHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.updateContext(
      (context: Context.Context<R>) =>
        Context.omit(McpInvocationContext)(context) as Context.Context<R>,
    ),
  );

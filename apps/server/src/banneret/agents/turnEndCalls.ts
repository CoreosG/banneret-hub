// Banneret Hub: tool calls an approval keeps for the end of the calling turn (docs/hub/map/safety.md).
// The MCP write gate needs an active run, so once the turn has ended the approval machine runs the kept
// call through the runner its toolkit registered here, not through MCP.
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type TurnEndRun = (
  caller: ThreadId,
  args: Record<string, unknown>,
) => Effect.Effect<unknown, { readonly message: string }>;

export class TurnEndCalls extends Context.Service<
  TurnEndCalls,
  {
    readonly register: (tool: string, run: TurnEndRun) => Effect.Effect<void>;
    /** Waits until the toolkit that owns `tool` has started. */
    readonly runner: (tool: string) => Effect.Effect<TurnEndRun>;
  }
>()("t3/banneret/agents/turnEndCalls") {}

export const layer = Layer.sync(TurnEndCalls, () => {
  const slots = new Map<string, Deferred.Deferred<TurnEndRun>>();
  const slot = (tool: string) => {
    const existing = slots.get(tool);
    if (existing) return existing;
    const created = Deferred.makeUnsafe<TurnEndRun>();
    slots.set(tool, created);
    return created;
  };
  return TurnEndCalls.of({
    register: Effect.fn("TurnEndCalls.register")(function* (tool: string, run: TurnEndRun) {
      yield* Deferred.succeed(slot(tool), run);
    }),
    runner: Effect.fn("TurnEndCalls.runner")(function* (tool: string) {
      return yield* Deferred.await(slot(tool));
    }),
  });
});

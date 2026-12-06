// The picker's link probe, run through the real query machinery with its RPC swapped for a counter:
// two opens of the palette within 30 seconds ask the linked machines once.
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, vi } from "vite-plus/test";

import { LINK_HEALTH_QUERY } from "./pickerLinkHealth";

const environmentId = EnvironmentId.make("link-health-env");

const harness = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make({
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online" as const,
    phase: "connected" as const,
    attempt: 1,
    generation: 1,
  });
  const generation = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Desk",
      httpBaseUrl: "https://desk.example.test",
      wsBaseUrl: "wss://desk.example.test",
    }),
    state,
    session: yield* SubscriptionRef.make(Option.some({} as never)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } as never);
  const registry = EnvironmentRegistry.EnvironmentRegistry.of({
    run: (
      _id: unknown,
      effect: Effect.Effect<unknown, never, EnvironmentSupervisor.EnvironmentSupervisor>,
    ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (
      _id: unknown,
      stream: Stream.Stream<unknown, never, EnvironmentSupervisor.EnvironmentSupervisor>,
    ) =>
      SubscriptionRef.changes(generation).pipe(
        Stream.switchMap(() =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ),
    stateChanges: () => SubscriptionRef.changes(state),
  } as never);
  return Atom.runtime(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry));
});

it.effect(
  "asks the linked machines once for two palette opens within 30 seconds, and again after",
  () =>
    Effect.gen(function* () {
      let now = 0;
      using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
      let probes = 0;
      const runtime = yield* harness;
      const family = createEnvironmentQueryAtomFamily(runtime, {
        label: LINK_HEALTH_QUERY.label,
        staleTimeMs: LINK_HEALTH_QUERY.staleTimeMs,
        execute: () => Effect.sync(() => ({ probe: (probes += 1) })),
      });
      const atom = family({ environmentId, input: undefined });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      // An open of the palette mounts the probe, reads it, and unmounts it when the palette closes.
      const open = Effect.gen(function* () {
        const unmount = registry.mount(atom);
        yield* Effect.yieldNow;
        const answer = yield* AtomRegistry.getResult(registry, atom, {
          suspendOnWaiting: true,
        }).pipe(Effect.tap(() => Effect.yieldNow));
        unmount();
        yield* Effect.yieldNow;
        return answer;
      });

      expect(yield* open).toEqual({ probe: 1 });
      now = 29_000;
      expect(yield* open).toEqual({ probe: 1 });
      expect(probes).toBe(1);
      now = 31_000;
      expect(yield* open).toEqual({ probe: 2 });
      expect(AsyncResult.isSuccess(registry.get(atom))).toBe(true);
    }),
);

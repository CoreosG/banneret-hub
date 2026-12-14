import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { firstUnconfirmedMachine } from "./firstDeviceStatus";

it("follows a linked prompt while the primary is confirmed, then clears it without reload", () => {
  const primary = EnvironmentId.make("primary");
  const linked = EnvironmentId.make("linked");
  const pending = Atom.family((_: EnvironmentId) => Atom.make(false));
  const first = firstUnconfirmedMachine([primary, linked], pending);
  const registry = AtomRegistry.make();
  const release = registry.mount(first);
  try {
    expect(registry.get(first)).toBeNull();
    registry.set(pending(linked), true);
    expect(registry.get(first)).toBe(linked);
    registry.set(pending(primary), true);
    expect(registry.get(first)).toBe(primary);
    registry.set(pending(primary), false);
    expect(registry.get(first)).toBe(linked);
    registry.set(pending(linked), false);
    expect(registry.get(first)).toBeNull();
  } finally {
    release();
    registry.dispose();
  }
});

// Banneret Hub: what a duty heartbeat says about the holder's provider usage: whether it is used up,
// and a percentage the relay shows only when the company turns that on. Never tokens or cost.
import type { PersonaHubModel, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import type { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type { DutyUsage } from "../relay/Personas.ts";
import { readUsage, windowAppliesToModel } from "../usageGuard/rules.ts";

const UNREAD: DutyUsage = { exhausted: false };
/** How old a reading may get before a duty heartbeat asks the provider again. */
const READING_MAX_AGE_MS = 5 * 60_000;

/** The accounts here that run the model. */
const accountsFor = (providers: ReadonlyArray<ServerProvider>, model: PersonaHubModel) =>
  providers.filter(
    (provider) =>
      provider.driver === model.provider &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      provider.models.some(({ slug }) => slug === model.id),
  );

/**
 * The usage of the emptiest account here that runs the duty's model, taken from its fullest window
 * that applies to that model. The duty is exhausted only when every such account is full, and an
 * account whose usage cannot be read is never called full.
 */
export function dutyUsageOf(
  providers: ReadonlyArray<ServerProvider>,
  model: PersonaHubModel,
  nowMs: number,
): DutyUsage {
  const percents = accountsFor(providers, model).map((provider) => {
    const reading = readUsage(provider.usageLimits, nowMs, provider.driver);
    if (reading.kind !== "percent") return null;
    const applying = reading.windows.filter((window) =>
      windowAppliesToModel({ ...window, driver: provider.driver, windowId: window.id }, model.id),
    );
    return applying.length ? Math.max(...applying.map((window) => window.percent)) : null;
  });
  const read = percents.filter((percent) => percent !== null);
  if (read.length === 0 || read.length < percents.length) return UNREAD;
  const percent = Math.min(...read);
  return {
    exhausted: percent >= 100,
    usagePercent: Math.floor(Math.min(100, Math.max(0, percent))),
  };
}

type Registry = Pick<ProviderRegistry["Service"], "getProviders" | "refreshUsageLimits">;

let here:
  | {
      readonly registry: Registry;
      readonly scope: Scope.Scope;
      /** When each account was last asked, so one that cannot answer is not asked every beat. */
      readonly askedAt: Map<ProviderInstanceId, number>;
    }
  | undefined;

export const installDutyUsage = Effect.fnUntraced(function* (registry: Registry) {
  const askedAt = new Map<ProviderInstanceId, number>();
  const installed = { registry, scope: yield* Effect.scope, askedAt };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      here = installed;
    }),
    () =>
      Effect.sync(() => {
        if (here === installed) here = undefined;
      }),
  );
});

/**
 * This machine's usage for a duty on `model`, from the readings behind the usage bars. T3 renews
 * those on a timer only while an app is open, so a heartbeat asks again for an old one. It does not
 * wait for the answer: a later heartbeat reports it.
 */
export const dutyUsage = Effect.fn("BanneretPersonas.dutyUsage")(function* (
  model: PersonaHubModel,
) {
  if (!here) return UNREAD;
  const { registry, scope, askedAt } = here;
  const providers = yield* registry.getProviders;
  const now = yield* Clock.currentTimeMillis;
  for (const { instanceId, usageLimits } of accountsFor(providers, model)) {
    const readAt = usageLimits ? Date.parse(usageLimits.checkedAt) : 0;
    if (now - Math.max(readAt, askedAt.get(instanceId) ?? 0) < READING_MAX_AGE_MS) continue;
    askedAt.set(instanceId, now);
    yield* registry.refreshUsageLimits(instanceId).pipe(Effect.forkIn(scope));
  }
  return dutyUsageOf(providers, model, now);
});

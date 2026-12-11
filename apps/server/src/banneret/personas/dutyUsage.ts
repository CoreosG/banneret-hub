// Banneret Hub: what a duty heartbeat says about the holder's provider usage: whether it is used up,
// and a percentage the relay shows only when the company turns that on. Never tokens or cost.
import type { PersonaHubModel, ServerProvider } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { DutyUsage } from "../relay/Personas.ts";
import { readUsage, windowAppliesToModel } from "../usageGuard/rules.ts";

const UNREAD: DutyUsage = { exhausted: false };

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
  const percents = providers
    .filter(
      (provider) =>
        provider.driver === model.provider &&
        provider.enabled &&
        provider.installed &&
        provider.auth.status !== "unauthenticated" &&
        provider.models.some(({ slug }) => slug === model.id),
    )
    .map((provider) => {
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

let providersHere: Effect.Effect<ReadonlyArray<ServerProvider>> | undefined;

export const installDutyUsage = (providers: Effect.Effect<ReadonlyArray<ServerProvider>>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      providersHere = providers;
    }),
    () =>
      Effect.sync(() => {
        if (providersHere === providers) providersHere = undefined;
      }),
  );

/** This machine's usage for a duty on `model`, from the readings behind the usage bars. */
export const dutyUsage = (model: PersonaHubModel) =>
  Effect.suspend(() =>
    providersHere
      ? Effect.map(Effect.all([providersHere, Clock.currentTimeMillis]), ([providers, now]) =>
          dutyUsageOf(providers, model, now),
        )
      : Effect.succeed(UNREAD),
  );

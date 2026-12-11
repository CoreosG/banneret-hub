import { describe, expect, it } from "@effect/vitest";
import type { ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { dutyUsage, dutyUsageOf, installDutyUsage } from "./dutyUsage.ts";

const model = { provider: "codex", id: "release-model" };
const now = Date.parse("2026-12-04T10:00:00Z");
const account = (windows: ReadonlyArray<{ percent: number; modelIds?: string[] }> | null) =>
  ({
    instanceId: "codex-work",
    driver: "codex",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [{ slug: "release-model" }],
    ...(windows && {
      usageLimits: {
        checkedAt: "2026-12-04T09:59:00Z",
        windows: windows.map(({ percent, modelIds }, index) => ({
          id: `window-${index}`,
          usedPercent: percent,
          resetsAt: "2026-12-04T12:00:00Z",
          ...(modelIds && { modelIds }),
        })),
      },
    }),
  }) as unknown as ServerProvider;
const usage = (...accounts: ServerProvider[]) => dutyUsageOf(accounts, model, now);

describe("dutyUsageOf", () => {
  it("reports the fullest window that applies to the model", () => {
    expect(
      usage(account([{ percent: 20 }, { percent: 63.8 }, { percent: 100, modelIds: ["other"] }])),
    ).toEqual({ exhausted: false, usagePercent: 63 });
    expect(usage(account([{ percent: 99.9 }]))).toEqual({ exhausted: false, usagePercent: 99 });
    expect(usage(account([{ percent: 100 }]))).toEqual({ exhausted: true, usagePercent: 100 });
  });

  it("is exhausted only when every account that runs the model is full", () => {
    expect(usage(account([{ percent: 100 }]), account([{ percent: 40 }]))).toEqual({
      exhausted: false,
      usagePercent: 40,
    });
  });

  it("never calls unread usage exhausted", () => {
    expect(usage(account(null))).toEqual({ exhausted: false });
    expect(usage(account([{ percent: 100 }]), account(null))).toEqual({ exhausted: false });
    expect(usage()).toEqual({ exhausted: false });
    expect(dutyUsageOf([account([{ percent: 100 }])], { ...model, id: "missing" }, now)).toEqual({
      exhausted: false,
    });
  });
});

describe("dutyUsage", () => {
  it.effect("asks the provider again for an old reading, since no app may be open to do it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let reading = account([{ percent: 40 }]);
        const asked: string[] = [];
        yield* installDutyUsage({
          getProviders: Effect.sync(() => [reading]),
          // The account ran out somewhere else; only asking again shows it.
          refreshUsageLimits: (instanceId) =>
            Effect.sync(() => {
              asked.push(String(instanceId));
              reading = account([{ percent: 100 }]);
            }),
        });
        const beat = Effect.gen(function* () {
          const usage = yield* dutyUsage(model);
          yield* Effect.yieldNow;
          return usage;
        });

        // Read a minute ago: nothing is asked.
        yield* TestClock.setTime(now);
        expect(yield* beat).toEqual({ exhausted: false, usagePercent: 40 });
        expect(asked).toEqual([]);

        // Old: this beat reports what it has and asks; the next one reports the answer.
        yield* TestClock.setTime(now + 4 * 60_000);
        expect(yield* beat).toEqual({ exhausted: false, usagePercent: 40 });
        expect(yield* beat).toEqual({ exhausted: true, usagePercent: 100 });
        expect(asked).toEqual(["codex-work"]);
      }),
    ),
  );

  it.effect("asks an account that cannot answer once in five minutes, not every beat", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let asked = 0;
        yield* installDutyUsage({
          getProviders: Effect.succeed([account(null)]),
          refreshUsageLimits: () =>
            Effect.sync(() => {
              asked += 1;
            }),
        });
        const beatAt = (minutes: number) =>
          TestClock.setTime(now + minutes * 60_000).pipe(
            Effect.andThen(dutyUsage(model)),
            Effect.andThen(Effect.yieldNow),
          );

        yield* beatAt(0);
        yield* beatAt(1);
        yield* beatAt(4);
        expect(asked).toBe(1);
        yield* beatAt(5);
        expect(asked).toBe(2);
      }),
    ),
  );
});

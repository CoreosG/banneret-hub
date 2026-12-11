import { describe, expect, it } from "@effect/vitest";
import type { ServerProvider } from "@t3tools/contracts";

import { dutyUsageOf } from "./dutyUsage.ts";

const model = { provider: "codex", id: "release-model" };
const now = Date.parse("2026-12-04T10:00:00Z");
const account = (windows: ReadonlyArray<{ percent: number; modelIds?: string[] }> | null) =>
  ({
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

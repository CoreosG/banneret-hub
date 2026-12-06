import type { ServerProvider, ServerProviderUsageLimits } from "@t3tools/contracts";

export const T0 = Date.parse("2026-12-06T10:00:00.000Z");
export const RESET = "2026-12-06T15:00:00.000Z";
export const LATER_RESET = "2026-12-06T20:00:00.000Z";

export const limits = (
  percent: number,
  resetsAt: string | undefined = RESET,
): ServerProviderUsageLimits => ({
  checkedAt: "2026-12-06T10:00:00.000Z",
  windows: [
    {
      id: "session",
      kind: "session",
      label: "Session",
      usedPercent: percent,
      ...(resetsAt === undefined ? {} : { resetsAt }),
    },
  ],
});

export const provider = (
  instanceId: string,
  driver: string,
  usageLimits: ServerProviderUsageLimits | undefined,
  extra: Partial<ServerProvider> = {},
) =>
  ({
    instanceId,
    driver,
    displayName: instanceId,
    enabled: true,
    installed: true,
    usageLimits,
    ...extra,
  }) as unknown as ServerProvider;

import { expect, it, vi } from "vite-plus/test";

import { canSendConfiguredCrashReports } from "./crashReportConfig";

it.each([
  [undefined, "https://relay.example", false],
  ["0", "https://relay.example", false],
  ["1", "  ", false],
  ["1", undefined, false],
  ["1", "https://relay.example", true],
])("uses opt-in %s and configured relay %s", (optIn, relay, expected) => {
  vi.stubEnv("EXPO_PUBLIC_BANNERET_CRASH_REPORTS", optIn);
  try {
    expect(canSendConfiguredCrashReports(relay)).toBe(expected);
  } finally {
    vi.unstubAllEnvs();
  }
});

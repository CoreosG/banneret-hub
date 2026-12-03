export const canSendCrashReports = (
  env: Readonly<Record<string, string | undefined>>,
): env is typeof env & { T3CODE_RELAY_URL: string } =>
  env.EXPO_PUBLIC_BANNERET_CRASH_REPORTS === "1" && Boolean(env.T3CODE_RELAY_URL?.trim());

export const canSendConfiguredCrashReports = (relayUrl: unknown) =>
  process.env.EXPO_PUBLIC_BANNERET_CRASH_REPORTS === "1" &&
  typeof relayUrl === "string" &&
  relayUrl.trim() !== "";

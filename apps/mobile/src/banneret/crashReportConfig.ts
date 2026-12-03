export const canSendCrashReports = (
  env: Readonly<Record<string, string | undefined>>,
): env is typeof env & { T3CODE_RELAY_URL: string } =>
  env.EXPO_PUBLIC_BANNERET_CRASH_REPORTS === "1" && Boolean(env.T3CODE_RELAY_URL?.trim());

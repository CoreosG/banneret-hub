const integrations = {
  claudeAgent: { nativeToolApprovals: false },
  codex: { nativeToolApprovals: false },
  cursor: { nativeToolApprovals: true },
} as const;

export function providerIntegration(driver: string | undefined) {
  return driver !== undefined && Object.hasOwn(integrations, driver)
    ? integrations[driver as keyof typeof integrations]
    : undefined;
}

export function hasProviderIntegration(driver: string | undefined) {
  return providerIntegration(driver) !== undefined;
}

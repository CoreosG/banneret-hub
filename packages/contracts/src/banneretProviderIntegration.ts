/**
 * The provider integration registry: the drivers that get company servers, own-copy protection,
 * answer turns and activity reporting. Each also has a profile in the plugin kit's builtIn.ts.
 */
const integrations = {
  claudeAgent: { nativeToolApprovals: false },
  codex: { nativeToolApprovals: false },
  cursor: { nativeToolApprovals: true },
  opencode: { nativeToolApprovals: false },
  antigravity: { nativeToolApprovals: false },
} as const;

export const integratedProviderDrivers: ReadonlyArray<string> = Object.keys(integrations);

export function providerIntegration(driver: string | undefined) {
  return driver !== undefined && Object.hasOwn(integrations, driver)
    ? integrations[driver as keyof typeof integrations]
    : undefined;
}

export function hasProviderIntegration(driver: string | undefined) {
  return providerIntegration(driver) !== undefined;
}

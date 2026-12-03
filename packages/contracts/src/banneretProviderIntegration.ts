const integrations = {
  claudeAgent: "supported",
  codex: "supported",
  cursor: "partial",
} as const;

export function providerIntegration(driver: string) {
  return Object.hasOwn(integrations, driver)
    ? integrations[driver as keyof typeof integrations]
    : "unsupported";
}

// The built-in profile data, with no validator: the Hub server bundles this file, and its
// single executable cannot load zod. The conformance tests check this data against the schema.
import claudeAgent from "./profiles/claudeAgent.json" with { type: "json" };
import codex from "./profiles/codex.json" with { type: "json" };
import cursor from "./profiles/cursor.json" with { type: "json" };
import type { ProviderProfile } from "./schema.ts";

// Profiles can describe native hooks before the Hub can run its own guards through them.
const providers = {
  claudeAgent: { profile: claudeAgent, integration: "supported" },
  codex: { profile: codex, integration: "supported" },
  cursor: { profile: cursor, integration: "partial" },
} as const;

// JSON imports widen literals. The profile checker validates this data.
export const builtInProfileData = Object.values(providers).map(
  ({ profile }) => profile as unknown as ProviderProfile,
);

export function providerIntegration(driver: string | undefined) {
  return driver !== undefined && Object.hasOwn(providers, driver)
    ? providers[driver as keyof typeof providers].integration
    : "unsupported";
}

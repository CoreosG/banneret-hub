// Banneret Hub: when a thread says that its provider's own permission prompts hold, not Hub guards.
import {
  PROVIDER_DISPLAY_NAMES,
  hasProviderIntegration,
  type OrchestrationV2ProviderSession,
} from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../providerInstances";

type Session = Pick<OrchestrationV2ProviderSession, "providerInstanceId" | "capabilities">;

/**
 * The line for a company thread, or null. A session reporting `client-boundary` enforcement cannot
 * hold the Hub's policy itself: the Hub only decides what the provider asks about. A provider with
 * no Hub integration has its own notice, which already says this.
 */
export function providerGuardNotice(
  companyWorkspace: boolean,
  provider: Pick<ProviderInstanceEntry, "instanceId" | "driverKind" | "displayName"> | undefined,
  sessions: ReadonlyArray<Session>,
): string | null {
  if (!companyWorkspace || !provider || !hasProviderIntegration(provider.driverKind)) return null;
  const session = sessions.findLast((s) => s.providerInstanceId === provider.instanceId);
  if (session?.capabilities.runtimePolicy.enforcement !== "client-boundary") return null;
  const name = PROVIDER_DISPLAY_NAMES[provider.driverKind] ?? provider.displayName;
  return `${name} uses its own permission prompts here. Hub guards apply only when it asks.`;
}

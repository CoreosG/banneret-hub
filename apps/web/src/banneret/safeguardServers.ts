// Banneret Hub: the MCP servers this Hub knows, for the Safeguards screen's Add list: this machine's
// own servers and the company's.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { serverEnvironment } from "../state/server";
import { knownMcpServers, type McpServerChoice } from "./safeguards.logic";

const companySources = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Company servers for safeguards",
  tag: "plugins.signIns",
});

export function useKnownMcpServers(
  environmentId: EnvironmentId,
  relayOrigin: string,
): ReadonlyArray<McpServerChoice> {
  const own = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const sources = useAtomValue(companySources({ environmentId, input: {} }));
  const gateway = useAtomValue(serverEnvironment.mcpGatewayServers({ environmentId, input: {} }));
  return knownMcpServers(
    sources._tag === "Success"
      ? sources.value.filter((source) => source.relayOrigin === relayOrigin)
      : [],
    Object.keys(own ?? {}),
    gateway._tag === "Success" ? gateway.value : null,
  );
}

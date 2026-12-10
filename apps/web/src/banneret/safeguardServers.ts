// Banneret Hub: the MCP servers this Hub knows, for the Safeguards screen's Add list: this machine's
// own servers and the company's.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { typedToolKey, type McpServerChoice } from "./safeguards.logic";

const companySources = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Company servers for safeguards",
  tag: "plugins.signIns",
});

export function useKnownMcpServers(
  environmentId: EnvironmentId,
  relayOrigin: string,
): ReadonlyArray<McpServerChoice> {
  const own = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const result = useAtomValue(companySources({ environmentId, input: {} }));
  const company = result._tag === "Success" ? result.value : [];
  return [
    // A company server goes by the name the Hub proxies it under.
    ...company.flatMap((source) =>
      source.relayOrigin === relayOrigin
        ? [{ name: `co-${source.sourceId}`, title: source.title }]
        : [],
    ),
    ...Object.keys(own ?? {}).map((name) => ({ name, title: name })),
  ].filter((server) => typedToolKey(server.name) !== null);
}

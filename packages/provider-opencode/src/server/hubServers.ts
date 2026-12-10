// Banneret Hub: what OpenCode sessions get from the Hub's plugins and company sources.
import type { ResolvedMcpServer } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";

/** A server from T3's own settings, in the shape the own-copy check reads. */
const asDeclared = ({ name, transport }: ResolvedMcpServer) =>
  [
    name,
    transport.type === "stdio"
      ? { command: [transport.command, ...transport.args] }
      : { url: transport.url },
  ] as const;

/**
 * Every server the person has declared for this session, for the own-copy check: the ones in
 * OpenCode's config and the ones in T3's settings.
 */
export const declaredServers = (
  session: McpProviderSessionConfig,
  configured: ReadonlyArray<readonly [string, unknown]>,
) => [...configured, ...(session.tools?.servers ?? []).map(asDeclared)];

/**
 * The servers a session adds beside T3's own: the person's from T3's settings, less the copies
 * switched off, then the Hub's. The Hub's point at the Hub, so a server T3 shares with other
 * clients gets none of them.
 */
export function sessionServers(
  session: McpProviderSessionConfig | undefined,
  external: boolean,
  switchedOff: ReadonlyArray<string>,
): ReadonlyArray<ResolvedMcpServer> {
  const hub = external ? {} : (session?.soloPlugins?.pluginOpenCode ?? {});
  return [
    ...(session?.tools?.servers ?? []).filter(
      ({ name }) => !switchedOff.includes(name) && !Object.hasOwn(hub, name),
    ),
    ...Object.entries(hub).map(([name, { url, headers }]): ResolvedMcpServer => ({
      name,
      transport: {
        type: "http",
        url,
        headers: Object.entries(headers).map(([header, value]) => ({
          name: header,
          value,
          sensitive: true,
        })),
      },
    })),
  ];
}

/** OpenCode 2 session rules that turn the person's copies off. A tool is named `<server>_<tool>`. */
export const switchedOffRules = (names: ReadonlyArray<string>) =>
  names.flatMap((name) => [
    {
      action: `${name.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`,
      resource: "*",
      effect: "deny" as const,
    },
    { action: "opencode_read_mcp_resource", resource: `${name}:*`, effect: "deny" as const },
  ]);

type HttpPluginServer = { type: "http"; url: string; headers: Record<string, string> };

export interface SoloPluginServers {
  readonly pluginClaude?: Record<string, HttpPluginServer>;
  readonly pluginCodex?: Record<string, { url: string; http_headers: Record<string, string> }>;
  readonly pluginCursor?: Record<string, HttpPluginServer>;
  readonly pluginOpenCode?: Record<string, HttpPluginServer>;
  readonly companyWorkspace?: boolean;
  /**
   * Present when a company source is among OpenCode's servers. Takes the MCP servers the agent's own
   * config declares, records what the person is told, and returns the names to switch off for this
   * session. `canSwitchOff` is false on a server T3 shares with other clients.
   */
  readonly switchOffInOpenCode?: (
    own: ReadonlyArray<readonly [name: string, server: unknown]>,
    canSwitchOff: boolean,
  ) => ReadonlyArray<string>;
}

type HttpPluginServer = { type: "http"; url: string; headers: Record<string, string> };

export interface SoloPluginServers {
  readonly pluginClaude?: Record<string, HttpPluginServer>;
  readonly pluginCodex?: Record<string, { url: string; http_headers: Record<string, string> }>;
  readonly pluginCursor?: Record<string, HttpPluginServer>;
  readonly companyWorkspace?: boolean;
}

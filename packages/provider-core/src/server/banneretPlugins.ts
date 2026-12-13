import type * as Effect from "effect/Effect";

type HttpPluginServer = { type: "http"; url: string; headers: Record<string, string> };

export interface SoloPluginServers {
  /** Re-read local registrations between prompts, only for a personal workspace. */
  readonly liveSolo?: {
    readonly revision: () => number;
    readonly initial: number;
    readonly read: Effect.Effect<Record<string, HttpPluginServer>>;
  };
  readonly pluginClaude?: Record<string, HttpPluginServer>;
  readonly pluginCodex?: Record<string, { url: string; http_headers: Record<string, string> }>;
  readonly pluginCursor?: Record<string, HttpPluginServer>;
  readonly pluginOpenCode?: Record<string, HttpPluginServer>;
  readonly pluginAntigravity?: Record<string, HttpPluginServer>;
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
  /**
   * The same for Antigravity. `declared` are the servers in T3's settings and `loaded` the ones agy
   * reads from its own config. Returns the Hub's servers under free names, the declared ones to leave
   * out of the session, and the loaded ones whose calls to refuse.
   */
  readonly switchOffInAntigravity?: (
    declared: ReadonlyArray<readonly [name: string, server: unknown]>,
    loaded: ReadonlyArray<readonly [name: string, server: unknown]>,
  ) => {
    readonly servers: Record<string, HttpPluginServer>;
    readonly leaveOut: ReadonlyArray<string>;
    readonly refuse: ReadonlyArray<string>;
  };
  /** A company workspace, where another agent's question can start a read-only turn. */
  readonly companyOwned?: boolean;
}

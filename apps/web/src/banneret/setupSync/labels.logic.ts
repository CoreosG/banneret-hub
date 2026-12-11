export const providers = {
  claudeCode: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
} as const;

/** A provider only a local adapter knows goes by its own id. */
export const providerName = (id: string) => providers[id as keyof typeof providers] ?? id;

/** The agent a proposal is for. Claude Code and Codex go by the instance asked to write it. */
export const proposalTarget = (provider: string, instance: string) =>
  provider === "claudeCode" || provider === "codex" ? instance : providerName(provider);

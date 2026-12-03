import { setupSyncThreadPrefix, type ProviderDriverKind, type ThreadId } from "@t3tools/contracts";

const policy = {
  runtimeMode: "approval-required",
  interactionMode: "plan",
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
} as const;

export function setupProposalPolicy(id: ThreadId, driver: ProviderDriverKind | undefined) {
  if (!id.startsWith(setupSyncThreadPrefix)) return undefined;
  if (driver !== "codex" && driver !== "claudeAgent")
    throw new Error("Agent setup proposals require Claude Code or Codex.");
  return policy;
}

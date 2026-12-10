import type { WorkspacePolicy } from "./workspacePolicy.ts";

/** A role whose list makes every tool ask first, for the approval mechanism's own tests. */
export const everyToolAsks: NonNullable<WorkspacePolicy["approvals"]> = {
  expiryMinutes: 10,
  asksFirst: () => true,
};

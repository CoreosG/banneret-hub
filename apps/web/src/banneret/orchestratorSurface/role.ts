// Banneret Hub: which orchestrator a thread is, from the saved designations alone. The Orchestrator
// surface is offered only in these threads, and it reads the workspace they belong to.
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { relayKey } from "../enrolmentStore";
import { useFeature } from "../featuresStore";
import { useOrchestrators } from "../orchestratorStore";
import { scopeOf } from "../threadMenu";
import { useWorkspaces } from "../workspacesStore";

export interface OrchestratorRole {
  readonly role: "main" | "project";
  readonly environmentId: EnvironmentId;
  /** Empty for Personal, which has no relay. */
  readonly relayOrigin: string;
  /** The project a project orchestrator belongs to. */
  readonly projectId: string | null;
}

const SEP = "\u0001";

/** `role SEP origin SEP projectId` of the thread, or null when it holds no role on this machine. */
export function roleKeyOf(
  byRelay: ReturnType<typeof useOrchestrators.getState>["byRelay"],
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
): string | null {
  const prefix = relayKey({ environmentId: ref.environmentId, relayOrigin: "" });
  for (const [key, designations] of Object.entries(byRelay)) {
    if (!key.startsWith(prefix)) continue;
    const origin = key.slice(prefix.length);
    if (designations.main === ref.threadId) return ["main", origin, ""].join(SEP);
    for (const [projectId, threadId] of Object.entries(designations.projects))
      if (threadId === ref.threadId) return ["project", origin, projectId].join(SEP);
  }
  return null;
}

export function parseRoleKey(
  environmentId: EnvironmentId,
  key: string | null,
): OrchestratorRole | null {
  if (key === null) return null;
  const [role, relayOrigin = "", projectId = ""] = key.split(SEP);
  return {
    role: role === "project" ? "project" : "main",
    environmentId,
    relayOrigin,
    projectId: projectId === "" ? null : projectId,
  };
}

/** The orchestrator role of a thread, null in an ordinary thread or where orchestrators are off. */
export function useOrchestratorRole(ref: ScopedThreadRef | null): OrchestratorRole | null {
  const key = useOrchestrators((state) => (ref ? roleKeyOf(state.byRelay, ref) : null));
  const role = ref ? parseRoleKey(ref.environmentId, key) : null;
  const workspaces = useWorkspaces();
  const scope = role ? scopeOf(role.environmentId, role.relayOrigin) : null;
  const on = useFeature(role?.environmentId, scope?.workspaceId ?? null, "orchestrators");
  // A workspace the machine no longer lists cannot show its data.
  return role && scope && on && (role.relayOrigin === "" || workspaces.length > 0) ? role : null;
}

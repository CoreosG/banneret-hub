import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface WorkspacePolicyTarget {
  readonly environmentId?: string;
  readonly relayOrigin?: string;
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
}

type WorkspacePolicy = {
  readonly approvals?: boolean;
  readonly personAuthority?: boolean;
  readonly deviceConfirmation?: boolean;
  readonly crossWorkspaceGrants?: boolean;
};

export const WorkspacePolicyContext = Context.Reference<WorkspacePolicyTarget>(
  "banneret/WorkspacePolicyContext",
  { defaultValue: () => ({}) },
);

export const policyTargetOf = (input: unknown): WorkspacePolicyTarget => {
  if (typeof input !== "object" || input === null) return {};
  const { threadId, projectId, workspaceId, workspace, relayOrigin, target, action } =
    input as Record<string, unknown>;
  const workspaceKey = typeof workspaceId === "string" ? workspaceId : workspace;
  return {
    ...policyTargetOf(target),
    ...policyTargetOf(action),
    ...(typeof threadId === "string" && { threadId }),
    ...(typeof relayOrigin === "string" && { relayOrigin }),
    ...(typeof projectId === "string" && { projectId }),
    ...(typeof workspaceKey === "string" && { workspaceId: workspaceKey }),
  };
};

const noPolicy = () => undefined;

// Company policy can resolve a rule for the workspace and authenticated actor here.
export const WorkspacePolicySource = Context.Reference<
  (target: WorkspacePolicyTarget) => WorkspacePolicy | undefined
>("banneret/WorkspacePolicySource", { defaultValue: () => noPolicy });

export const hasWorkspacePolicy = Effect.map(
  WorkspacePolicySource,
  (resolve) => resolve !== noPolicy,
);

export const resolveWorkspacePolicy = Effect.fn("resolveWorkspacePolicy")(function* (
  mechanism: keyof WorkspacePolicy,
  target: WorkspacePolicyTarget = {},
) {
  const resolve = yield* WorkspacePolicySource;
  return resolve({ ...(yield* WorkspacePolicyContext), ...target })?.[mechanism] === true;
});

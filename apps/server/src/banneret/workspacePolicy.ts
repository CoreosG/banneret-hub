import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface WorkspacePolicyTarget {
  readonly environmentId?: string;
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly sessionId?: string;
}

type WorkspacePolicy = {
  readonly approvals?: boolean;
  readonly personAuthority?: boolean;
  readonly deviceConfirmation?: boolean;
  readonly crossWorkspaceGrants?: boolean;
};

// Company policy can resolve a rule for the workspace and authenticated actor here.
export const WorkspacePolicySource = Context.Reference<
  (target: WorkspacePolicyTarget) => WorkspacePolicy | undefined
>("banneret/WorkspacePolicySource", { defaultValue: () => () => undefined });

export const resolveWorkspacePolicy = (
  mechanism: keyof WorkspacePolicy,
  target: WorkspacePolicyTarget = {},
) => Effect.map(WorkspacePolicySource, (resolve) => resolve(target)?.[mechanism] === true);

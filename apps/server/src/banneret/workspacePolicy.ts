// Banneret Hub: the one question every gate asks: which safeguards apply to this target
// (docs/hub/map/safety.md#safeguards). Nothing applies until `safeguards.ts` installs the provider.
import { defaultSafeguardExpiryMinutes, type SafeguardedTool } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

export interface WorkspacePolicyTarget {
  readonly environmentId?: string;
  readonly relayOrigin?: string;
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  /** Asks about every joined company workspace together, for screens and device management. */
  readonly anyWorkspace?: true;
}

export interface WorkspacePolicy {
  /** Present while the role's list makes something ask first. */
  readonly approvals?: {
    readonly expiryMinutes: number;
    readonly asksFirst: (tool: SafeguardedTool) => boolean;
  };
  /** Also makes the workspace's sensitive changes person-only. */
  readonly deviceConfirmation?: boolean;
  readonly crossWorkspaceGrants?: boolean;
}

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

type Resolver = (
  target: WorkspacePolicyTarget,
) => WorkspacePolicy | undefined | Effect.Effect<WorkspacePolicy | undefined>;

// One provider per server. Gates run in fibers built below and beside it, so it is installed here
// rather than threaded through every layer.
let installed: Resolver | undefined;
export const installWorkspacePolicy = (resolver: Resolver) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      installed = resolver;
    }),
    () =>
      Effect.sync(() => {
        if (installed === resolver) installed = undefined;
      }),
  );
const ambient: Resolver = (target) => installed?.(target);

export const WorkspacePolicySource = Context.Reference<Resolver>("banneret/WorkspacePolicySource", {
  defaultValue: () => ambient,
});

const listeners = new Set<Queue.Queue<void>>();
export const notifyWorkspacePolicyChanged = () => {
  for (const queue of listeners) Queue.offerUnsafe(queue, undefined);
};
/** Emits once on subscribe, then after every change of any joined workspace's safeguards. */
export const workspacePolicyChanges = Stream.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => listeners.add(queue)),
      () => Effect.sync(() => listeners.delete(queue)),
    );
    return Stream.concat(Stream.make(undefined), Stream.fromQueue(queue));
  }),
);

export const workspacePolicyFor = Effect.fn("workspacePolicyFor")(function* (
  target: WorkspacePolicyTarget = {},
) {
  const found = (yield* WorkspacePolicySource)({
    ...(yield* WorkspacePolicyContext),
    ...target,
  });
  return Effect.isEffect(found) ? yield* found : found;
});

type Mechanism = keyof WorkspacePolicy;
const turnsOn = (policy: WorkspacePolicy | undefined, mechanism: Mechanism) =>
  mechanism === "approvals" ? policy?.approvals !== undefined : policy?.[mechanism] === true;

/** Whether the target's workspace turns this safeguard on. A target with no workspace: no. */
export const resolveWorkspacePolicy = (mechanism: Mechanism, target: WorkspacePolicyTarget = {}) =>
  Effect.map(workspacePolicyFor(target), (policy) => turnsOn(policy, mechanism));

/** Whether any joined company workspace turns this safeguard on for this machine's person. */
export const anyWorkspacePolicy = (mechanism: Mechanism) =>
  resolveWorkspacePolicy(mechanism, { anyWorkspace: true });

export const hasWorkspacePolicy = Effect.map(
  workspacePolicyFor({ anyWorkspace: true }),
  (policy) =>
    turnsOn(policy, "approvals") ||
    turnsOn(policy, "deviceConfirmation") ||
    turnsOn(policy, "crossWorkspaceGrants"),
);

/** Whether the role's list holds this call for the owner's card in the target's workspace. */
export const toolAsksFirst = (tool: SafeguardedTool, target: WorkspacePolicyTarget = {}) =>
  Effect.map(workspacePolicyFor(target), (policy) => policy?.approvals?.asksFirst(tool) === true);

/** How long a held call waits in the target's workspace. */
export const approvalWaitMs = (target: WorkspacePolicyTarget = {}) =>
  Effect.map(
    workspacePolicyFor(target),
    (policy) => (policy?.approvals?.expiryMinutes ?? defaultSafeguardExpiryMinutes) * 60_000,
  );

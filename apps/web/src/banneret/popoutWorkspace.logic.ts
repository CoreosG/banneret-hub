// Banneret Hub: what a popped-out thread may show. A pop-out is bound to the workspace it was opened
// from and keeps it while the main window switches. It shows its thread only while the thread route
// guard would, with that workspace active.
import { DEFAULT_WORKSPACE_LABEL, type BanneretWorkspace } from "@t3tools/contracts";

import type { ActiveWorkspaceId } from "./workspaces.logic";

export type PopoutWorkspaceVerdict =
  /** Not enough has loaded to say. Nothing of the thread is drawn. */
  | { readonly kind: "wait" }
  /** The pop-out closes. */
  | { readonly kind: "refuse" }
  /** `label` is null for a person without workspaces, who sees upstream's pop-out. */
  | { readonly kind: "show"; readonly id: ActiveWorkspaceId; readonly label: string | null };

export function popoutWorkspaceVerdict(input: {
  /** Undefined until the pop-out has seen which workspace its thread is in. */
  readonly bound: ActiveWorkspaceId | undefined;
  /** The workspaces the person is in. */
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  /** Whether the thread's machine has listed its workspaces, and the thread and project are known. */
  readonly loaded: boolean;
  /** The workspace the route guard puts the thread in: null is Default, undefined is none. */
  readonly threadWorkspaceId: ActiveWorkspaceId | undefined;
}): PopoutWorkspaceVerdict {
  const { bound, workspaces, loaded, threadWorkspaceId } = input;
  const own = typeof bound === "string" ? workspaces.find(({ id }) => id === bound) : undefined;
  // A workspace the person left, or deleted, is refused before anything else is known. Its projects
  // fall back to Default, which must not bring the pop-out along.
  if (typeof bound === "string" && own === undefined) return { kind: "refuse" };
  if (!loaded) return { kind: "wait" };
  // A thread whose owner was lost shows in no workspace.
  if (threadWorkspaceId === undefined) return { kind: "refuse" };
  if (bound !== undefined && threadWorkspaceId !== bound) return { kind: "refuse" };
  const workspace = workspaces.find(({ id }) => id === threadWorkspaceId);
  return {
    kind: "show",
    id: threadWorkspaceId,
    label: workspaces.length === 0 ? null : (workspace?.name ?? DEFAULT_WORKSPACE_LABEL),
  };
}

import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  type EnvironmentId,
  type ScratchOwners,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { create } from "zustand";
import { useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  effectiveWorkspaceId,
  isWorkspaceScratch,
  type WorkspaceBinding,
} from "./workspaces.logic";
import { currentWorkspaces } from "./workspacesStore";
import { readScopedWorkspaceChoice } from "./workspaceScope";

const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "No project workspace ownership",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwners,
  idleTtlMs: 0,
});
export const useScratchOwners = create<{
  byEnvironment: Readonly<Record<string, ScratchOwners>>;
  /** Machines whose ownership store cannot be read; their No project threads show in Personal. */
  unreadable: Readonly<Record<string, true>>;
}>(() => ({ byEnvironment: {}, unreadable: {} }));

export function subscribeScratchOwners(environmentId: EnvironmentId) {
  const forget = () =>
    useScratchOwners.setState((state) => {
      const { [environmentId]: _owners, ...byEnvironment } = state.byEnvironment;
      const { [environmentId]: _unreadable, ...unreadable } = state.unreadable;
      return { byEnvironment, unreadable };
    });
  const unsubscribe = appAtomRegistry.subscribe(
    changes({ environmentId, input: {} }),
    (result) => {
      // A lost stream drops the snapshot; the shells' own hints place threads meanwhile.
      if (AsyncResult.isFailure(result)) return forget();
      if (!AsyncResult.isSuccess(result)) return;
      const value = result.value;
      if ("unreadable" in value && value.unreadable === true) {
        forget();
        useScratchOwners.setState((state) => ({
          unreadable: { ...state.unreadable, [environmentId]: true },
        }));
        return;
      }
      useScratchOwners.setState((state) => {
        const { [environmentId]: _unreadable, ...unreadable } = state.unreadable;
        return {
          byEnvironment: { ...state.byEnvironment, [environmentId]: value as ScratchOwners },
          unreadable,
        };
      });
    },
    { immediate: true },
  );
  return () => {
    unsubscribe();
    forget();
  };
}

function activeWorkspaceId(binding: WorkspaceBinding) {
  return effectiveWorkspaceId(readScopedWorkspaceChoice(binding), currentWorkspaces());
}

const DRAFT_KEY = "banneret-scratch:";
const scratchDraftKey = (environmentId: EnvironmentId, binding: WorkspaceBinding) =>
  DRAFT_KEY + JSON.stringify([environmentId, activeWorkspaceId(binding)]);

export function deriveDraftProjectKey(
  project: Parameters<typeof deriveLogicalProjectKeyFromSettings>[0] & {
    readonly legacyScratch?: true | undefined;
  },
  settings: Parameters<typeof deriveLogicalProjectKeyFromSettings>[1],
  binding: WorkspaceBinding,
) {
  return isWorkspaceScratch(project)
    ? scratchDraftKey(project.environmentId, binding)
    : deriveLogicalProjectKeyFromSettings(project, settings);
}

/** undefined means a draft made before workspace scoping or one moved here from a project. */
export function scratchDraftOwner(key: string | null | undefined): string | null | undefined {
  if (!key?.startsWith(DRAFT_KEY)) return undefined;
  return (JSON.parse(key.slice(DRAFT_KEY.length)) as [EnvironmentId, string | null])[1];
}

type DraftId = Parameters<ReturnType<typeof useComposerDraftStore.getState>["getDraftSession"]>[0];

export function scratchOwnedStart<
  TInput extends {
    environmentId: EnvironmentId;
    input: { threadId: ThreadId; bootstrap?: { createThread?: unknown } | undefined };
  },
  TResult,
>(
  start: (input: TInput) => Promise<TResult>,
  {
    activeProjectIsScratch,
    draftId,
    workspace,
  }: { activeProjectIsScratch: boolean; draftId: DraftId | null; workspace: WorkspaceBinding },
  input: TInput,
) {
  if (input.input.bootstrap?.createThread === undefined) return start(input);
  const draft = draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
  const owner = scratchDraftOwner(draft?.logicalProjectKey);
  if (!activeProjectIsScratch && owner === undefined) return start(input);
  const workspaceId = owner === undefined ? activeWorkspaceId(workspace) : owner;
  return start({
    ...input,
    input: { ...input.input, scratchWorkspaceId: workspaceId ?? "personal" },
  });
}

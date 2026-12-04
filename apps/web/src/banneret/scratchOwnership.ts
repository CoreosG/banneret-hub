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
import { effectiveWorkspaceId, isWorkspaceScratch, resolveWorkspaces } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "No project workspace ownership",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwners,
  idleTtlMs: 0,
});
export const useScratchOwners = create<{
  byEnvironment: Readonly<Record<string, ScratchOwners>>;
}>(() => ({ byEnvironment: {} }));

export function subscribeScratchOwners(environmentId: EnvironmentId) {
  const forget = () =>
    useScratchOwners.setState((state) => {
      if (!Object.hasOwn(state.byEnvironment, environmentId)) return state;
      const byEnvironment = { ...state.byEnvironment };
      delete byEnvironment[environmentId];
      return { byEnvironment };
    });
  const unsubscribe = appAtomRegistry.subscribe(
    changes({ environmentId, input: {} }),
    (result) => {
      // A lost stream drops the snapshot so its threads wait again; a first load keeps the last one.
      if (AsyncResult.isFailure(result)) return forget();
      if (!AsyncResult.isSuccess(result)) return;
      useScratchOwners.setState((state) => ({
        byEnvironment: { ...state.byEnvironment, [environmentId]: result.value },
      }));
    },
    { immediate: true },
  );
  return () => {
    unsubscribe();
    forget();
  };
}

function activeWorkspaceId() {
  const { local, byEnvironment, activeId } = useWorkspacesStore.getState();
  return effectiveWorkspaceId(activeId, resolveWorkspaces(local, ...Object.values(byEnvironment)));
}

const DRAFT_KEY = "banneret-scratch:";
const scratchDraftKey = (environmentId: EnvironmentId) =>
  DRAFT_KEY + JSON.stringify([environmentId, activeWorkspaceId()]);

export function deriveDraftProjectKey(
  project: Parameters<typeof deriveLogicalProjectKeyFromSettings>[0] & {
    readonly legacyScratch?: true | undefined;
  },
  settings: Parameters<typeof deriveLogicalProjectKeyFromSettings>[1],
) {
  return isWorkspaceScratch(project)
    ? scratchDraftKey(project.environmentId)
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
  { activeProjectIsScratch, draftId }: { activeProjectIsScratch: boolean; draftId: DraftId | null },
  input: TInput,
) {
  if (input.input.bootstrap?.createThread === undefined) return start(input);
  const draft = draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
  const owner = scratchDraftOwner(draft?.logicalProjectKey);
  if (!activeProjectIsScratch && owner === undefined) return start(input);
  const workspaceId = owner === undefined ? activeWorkspaceId() : owner;
  return start({
    ...input,
    input: { ...input.input, scratchWorkspaceId: workspaceId ?? "personal" },
  });
}

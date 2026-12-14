import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { scratchDraftOwner } from "./scratchOwnership";

const preview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Check Claude selection",
  tag: "banneretWorkspaces.claudePreview",
});
const changes = new EventTarget();
export const notifyAccountChange = () => changes.dispatchEvent(new Event("change"));

export interface ClaudePreview {
  readonly hold?: string;
  readonly code?: string;
  readonly workspace?: string;
  readonly reselect?: string;
  readonly instanceId?: ProviderInstanceId;
}

/** The one sentence the composer, the Send button and a held send share. */
export function claudeHoldText(
  preview: ClaudePreview | undefined,
  entries: ReadonlyArray<{ readonly instanceId: string; readonly displayName: string }>,
) {
  const chosen = entries.find((entry) => entry.instanceId === preview?.reselect);
  if (!chosen) return preview?.hold;
  const sameName = entries.some(
    (entry) => entry !== chosen && entry.displayName === chosen.displayName,
  );
  const name = sameName ? `${chosen.displayName} · ${chosen.instanceId}` : chosen.displayName;
  return `This workspace uses ${name}. Select it in the model picker, then press Send.`;
}

/** A late reply for another thread, machine or scratch owner can never change this draft. */
export function useWorkspaceClaude(input: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  target: ScopedThreadRef | DraftId;
  instanceId: string | undefined;
  model: string | undefined;
  implicit: boolean;
  checkedAt: string | undefined;
  /** The instance the thread runs on; absent for a draft. */
  previousId: string | undefined;
}) {
  const { environmentId, projectId, target, instanceId, model, implicit, checkedAt, previousId } =
    input;
  const threadId = typeof target === "string" ? undefined : target.threadId;
  const draftKey = useComposerDraftStore((state) =>
    typeof target === "string" ? state.getDraftSession(target)?.logicalProjectKey : undefined,
  );
  const owner = scratchDraftOwner(draftKey);
  const launchWorkspace = owner === null ? "personal" : owner;
  const key = JSON.stringify([
    environmentId,
    projectId,
    threadId,
    typeof target === "string" ? target : null,
    launchWorkspace,
    instanceId,
    model,
    implicit,
    checkedAt,
    previousId,
  ]);
  const [current, setCurrent] = useState<ClaudePreview & { readonly key: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the draft with the executing machine's local account and discard late responses
  useEffect(() => {
    if (!instanceId || !projectId) return;
    const request = { generation: 0 };
    function refresh() {
      if (!instanceId || !projectId) return;
      const ticket = ++request.generation;
      void runAtomCommand(appAtomRegistry, preview, {
        environmentId,
        input: {
          projectId,
          instanceId,
          implicit,
          ...(model && { model }),
          ...(threadId && { threadId }),
          ...(threadId && previousId && { previousId }),
          ...(launchWorkspace && { launchWorkspace }),
        },
      })
        .then((reply) => {
          if (ticket !== request.generation) return;
          if (reply._tag !== "Success") {
            setCurrent(undefined);
            return;
          }
          const { instanceId: id, ...held } = reply.value;
          setCurrent({
            ...held,
            key,
            ...(id && { instanceId: ProviderInstanceId.make(id) }),
          });
        })
        .catch(() => {
          if (ticket === request.generation) setCurrent(undefined);
        });
    }
    changes.addEventListener("change", refresh);
    refresh();
    return () => {
      request.generation++;
      changes.removeEventListener("change", refresh);
    };
  }, [
    key,
    environmentId,
    projectId,
    threadId,
    launchWorkspace,
    instanceId,
    model,
    implicit,
    previousId,
  ]);
  return current?.key === key ? current : undefined;
}

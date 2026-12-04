// Banneret Hub: the project of whatever the chat route shows, a server thread or a draft, however it
// was opened (palette, sidebar, link, notification). The workspace auto-switch follows it.
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useParams } from "@tanstack/react-router";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEnvironmentThread } from "../state/threads";
import { useComposerDraftStore } from "../composerDraftStore";
import { useProject, useThreadShell } from "../state/entities";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../threadRoutes";
import type { Project } from "../types";

export interface RouteProject {
  /**
   * The routed thread and its project. A draft keeps its thread id when it is sent, so sending a
   * draft does not count as opening something new; moving a draft to another project does.
   */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly source?: { readonly scratchWorkspaceId?: string | null | undefined };
  readonly draftKey?: string | null;
  /** Null until the project has loaded. */
  readonly project: Project | null;
}

export function useRouteProject(): RouteProject | null {
  return useThreadTargetProject(resolveThreadRouteTarget(useParams({ strict: false })));
}

export function useThreadTargetProject(target: ThreadRouteTarget | null): RouteProject | null {
  const promoted = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getPromotedDraftRedirect(target.draftId) : null,
  );
  const ref = target?.kind === "server" ? target.threadRef : promoted;
  const shell = useThreadShell(ref);
  const detail = useEnvironmentThread(
    shell === null ? (ref?.environmentId ?? null) : null,
    shell === null ? (ref?.threadId ?? null) : null,
  );
  const thread = shell ?? Option.getOrNull(detail.data)?.thread;
  // A thread that was just sent may not have its shell yet; its draft still names the project.
  const draft = useComposerDraftStore((store) =>
    target === null
      ? null
      : target.kind === "draft"
        ? store.getDraftSession(target.draftId)
        : store.getDraftSessionByRef(target.threadRef),
  );
  const owner =
    thread && ref
      ? { environmentId: ref.environmentId, threadId: thread.id, projectId: thread.projectId }
      : draft;
  const project = useProject(
    owner === null ? null : scopeProjectRef(owner.environmentId, owner.projectId),
  );
  if (owner === null) return null;
  const threadKey = scopedThreadKey(scopeThreadRef(owner.environmentId, owner.threadId));
  return {
    key: `${threadKey}|${owner.projectId}`,
    project,
    environmentId: owner.environmentId,
    id: owner.threadId,
    ...(shell === null ? {} : { source: shell.source }),
    ...(thread || !draft ? {} : { draftKey: draft.logicalProjectKey }),
  };
}

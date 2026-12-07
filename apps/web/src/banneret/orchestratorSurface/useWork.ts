// Banneret Hub: what the Work tab reads: the person's Needs you rows, the orchestrator's open items, the
// agents and chats it started, its project orchestrators and their pull requests. Each is hidden when
// empty. Needs you reads the relay feed of the orchestrator's own company and this machine's held calls.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useNeedsWaiting } from "./useNeedsWaiting";
import { useEffect, useState } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { callApprovalsFeed } from "../CallApprovals";
import { usePendingRecipes } from "../chat/pendingRecipes";
import { recipesOffered } from "../chat/recipes";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { offersSection } from "../relayFeed.logic";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { threadPlace } from "./inWorkspace";
import { feedRows, heldCallRows, recipeDraftRows, type NeedsRow } from "./needsYou";
import { byNewestChange, useOpenItems } from "./openItems";
import type { OrchestratorRole } from "./role";
import { projectOrchestratorRow, pullRequestRows, workRows } from "./workModel";

/** The current time, moved on once a minute, for "12 min ago" lines. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for relative times
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function useWork(
  thread: ScopedThreadRef,
  role: OrchestratorRole,
  workspaceId: string,
  companyChat: EnterpriseFeed | null,
) {
  const connected = useConnectedEnvironmentIds();
  const enterprise = useEnterpriseFeed();
  const shells = useQuietThreadShells();
  const held = useAtomValue(
    callApprovalsFeed({ environmentId: thread.environmentId, input: { workspaceId } }),
  );
  const designations = useOrchestrators(
    (state) =>
      state.byRelay[
        relayKey({ environmentId: thread.environmentId, relayOrigin: role.relayOrigin })
      ],
  );
  const {
    items,
    closed: closedItems,
    closedLoaded,
    details,
    open,
    act,
    loadClosed,
  } = useOpenItems(thread.environmentId, workspaceId);
  const now = useNow();

  // Personal is `null`; a held call, a question or a link of another workspace never shows here.
  const here = workspaceId === "personal" ? null : workspaceId;
  const knows = {
    environment: (id: string) => connected.includes(id as EnvironmentId),
    thread: (environmentId: string, threadId: string) => threadPlace(environmentId, threadId, here),
  };
  const fromRelay =
    role.relayOrigin !== "" &&
    enterprise !== null &&
    enterprise.target.relayOrigin === role.relayOrigin &&
    enterprise.workspace.id === workspaceId &&
    offersSection(enterprise.feed, "needs")
      ? feedRows(enterprise.feed.needs ?? [], knows)
      : [];
  const calls = heldCallRows(
    thread.environmentId,
    (held?._tag === "Success" ? held.value : []).filter(
      (call) => threadPlace(thread.environmentId, call.threadId, here) === "here",
    ),
  );
  const candidates = shells
    .filter(
      (shell) =>
        shell.environmentId === thread.environmentId &&
        shell.lineage.parentThreadId === thread.threadId &&
        threadPlace(shell.environmentId, shell.id, here) === "here" &&
        (shell.hasPendingApprovals || shell.hasPendingUserInput || shell.pendingSubagentRequest),
    )
    .slice(0, 100);
  const pending = useNeedsWaiting(thread.environmentId, workspaceId, candidates);
  const asking = pending.flatMap((row): NeedsRow[] => {
    const shell = candidates.find((candidate) => candidate.id === row.threadId);
    if (!shell) return [];
    const approval = row.kind === "approval";
    return [
      {
        id: `thread:${row.threadId}`,
        kind: approval ? "thread_approval" : "thread_question",
        label: approval ? "Approval" : "Question",
        title: `${row.title} is waiting for you`,
        meta: "Opens at the question",
        at: shell.updatedAt,
        source: { kind: "thread", environmentId: shell.environmentId, threadId: shell.id },
      },
    ];
  });
  const recipeTarget =
    companyChat && recipesOffered(companyChat.feed.chatFlags ?? []) ? companyChat.target : null;
  const pendingRecipes = usePendingRecipes(recipeTarget);
  const drafts = recipeTarget && !pendingRecipes.error ? recipeDraftRows(pendingRecipes.value ?? []) : [];
  const needs: NeedsRow[] = [...calls, ...asking, ...drafts, ...fromRelay];

  const live = [...items].sort(byNewestChange);
  const closed = [...closedItems].sort(byNewestChange);
  const agents = workRows(shells, thread, now);
  const prs = pullRequestRows(shells, thread);
  const projects =
    role.role !== "main" || designations === undefined
      ? []
      : Object.entries(designations.projects)
          .filter(([, threadId]) => threadId !== designations.main)
          .flatMap(([projectId, threadId]) => {
            const shell = shells.find(
              (s) => s.id === threadId && s.environmentId === thread.environmentId,
            );
            if (
              !shell ||
              shell.archivedAt ||
              shell.settledAt ||
              shell.settledOverride === "settled"
            )
              return [];
            const last = items
              .filter((item) => item.project === projectId)
              .map((item) => item.updatedAt)
              .sort()
              .at(-1);
            return [projectOrchestratorRow(shell, projectId, shells, last ?? null)];
          });
  return {
    needs,
    refreshRecipes: pendingRecipes.refresh,
    live,
    closed,
    closedLoaded,
    agents,
    prs,
    projects,
    details,
    open,
    act,
    loadClosed,
    now,
  };
}

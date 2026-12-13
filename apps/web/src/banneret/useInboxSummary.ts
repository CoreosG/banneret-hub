import { usePersonaApprovals } from "./personas/PersonaApprovals";
import { offersSection } from "./relayFeed.logic";
import { usePendingWorkflow } from "./WorkflowReview";
import { useBoardStatusProblems } from "./ProjectStatusNotice";
import { useMovedTaskCount } from "./MovedTaskNeeds";
import { useWorktreeCount } from "./WorktreeNeeds";
import { useHeldCallCount } from "./CallApprovals";
import { usePendingRecipes } from "./chat/pendingRecipes";
import { recipesOffered } from "./chat/recipes";
import { useActiveWorkspaceId, useFeaturePages } from "./featuresStore";
import { needsFigure } from "./today.logic";
import type { EnterpriseFeed } from "./useEnterpriseFeed";
import { useWorkflowQuestionNeeds } from "./WorkflowQuestionNeeds";

/** These local decisions are separate from the relay's paginated Needs you list. */
export function useInboxSummary(enterprise: EnterpriseFeed | null) {
  const workspaceId = useActiveWorkspaceId();
  const showsPage = useFeaturePages();
  const held = useHeldCallCount();
  const workflowQuestions = useWorkflowQuestionNeeds(workspaceId);
  const visible = showsPage("/needs", workspaceId);
  const workflowPending = usePendingWorkflow(visible) !== null;
  const worktreeCount = useWorktreeCount(visible);
  const scheduleCount = useMovedTaskCount(visible);
  const active = visible && enterprise?.workspace.id === workspaceId ? enterprise : null;
  const personaApprovals = usePersonaApprovals(
    active && offersSection(active.feed, "needs") ? active : null,
  );
  // The relay already counts persona requests as review questions, even on
  // pages we haven't loaded. A grant, report or memory note is a separate decision.
  const personaCount =
    personaApprovals.reports.length +
    personaApprovals.memory.length +
    personaApprovals.lists.reduce((count, list) => count + list.grants.length, 0);
  const boardRead = active?.feed.board;
  const pending = useBoardStatusProblems(active);
  const pendingCards = pending.flatMap((pending) => {
    const { boardId, itemId } = pending.projectBoard;
    const board = boardRead?.value?.boards.find(({ id }) => id === boardId)?.board;
    const card = board?.cards.find(
      ({ task, projectItem }) => task.id === pending.taskId && projectItem?.id === itemId,
    );
    return card ? [{ card, pending }] : [];
  });
  const recipeTarget = active && recipesOffered(active.feed.chatFlags ?? []) ? active.target : null;
  const recipes = usePendingRecipes(recipeTarget);
  const recipeCount = recipes.value?.length ?? 0;
  const waiting =
    held +
    personaCount +
    Number(workflowPending) +
    workflowQuestions.length +
    recipeCount +
    worktreeCount +
    scheduleCount +
    pendingCards.length;
  return {
    held,
    personaApprovals,
    personaCount,
    workflowQuestions,
    workflowPending,
    recipeCount,
    worktreeCount,
    scheduleCount,
    pendingCards,
    waiting,
    count: needsFigure(enterprise?.feed ?? null, waiting),
  };
}

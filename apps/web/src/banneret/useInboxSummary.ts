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
  const worktreeCount = useWorktreeCount(visible);
  const scheduleCount = useMovedTaskCount(visible);
  const recipeTarget =
    enterprise &&
    enterprise.workspace.id === workspaceId &&
    visible &&
    recipesOffered(enterprise.feed.chatFlags ?? [])
      ? enterprise.target
      : null;
  const recipes = usePendingRecipes(recipeTarget);
  const recipeCount = recipes.value?.length ?? 0;
  const waiting = held + workflowQuestions.length + recipeCount + worktreeCount + scheduleCount;
  return {
    held,
    workflowQuestions,
    recipeCount,
    worktreeCount,
    scheduleCount,
    waiting,
    count: needsFigure(enterprise?.feed ?? null, waiting),
  };
}

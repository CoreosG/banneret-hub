import { usePersonaApprovals } from "./personas/PersonaApprovals";
import { offersSection } from "./relayFeed.logic";
import { usePendingWorkflow } from "./WorkflowReview";
import { useBoardStatusProblems } from "./ProjectStatusNotice";
import { useMovedTaskSummary } from "./MovedTaskNeeds";
import { useWorktreeSummary } from "./WorktreeNeeds";
import { useHeldCallCount } from "./CallApprovals";
import { usePendingRecipes } from "./chat/pendingRecipes";
import { recipesOffered } from "./chat/recipes";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useOpenItems } from "./orchestratorSurface/openItems";
import { useActiveWorkspaceId, useFeature, useFeaturePages } from "./featuresStore";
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
  const workflow = usePendingWorkflow(visible);
  const workflowPending = workflow.ref !== null;
  const worktrees = useWorktreeSummary(visible);
  const schedules = useMovedTaskSummary(visible);
  const active = visible && enterprise?.workspace.id === workspaceId ? enterprise : null;
  // An unjoined company or a Solo workspace must never fall back to Default's decisions.
  const primary = usePrimaryEnvironmentId();
  const machine =
    workspaceId === null
      ? primary
      : active?.enrolment.me?.admission === "outside"
        ? null
        : active?.environmentId;
  const enabled = useFeature(machine, workspaceId, "orchestrators");
  const scope = workspaceId ?? "personal";
  const open = useOpenItems(machine ?? "", scope, visible && !!machine && enabled);
  const decisions =
    visible && machine && enabled
      ? {
          environmentId: machine,
          open,
          items: open.items.filter((item) => item.workspace === scope),
        }
      : null;
  const decisionCount = decisions?.items.length ?? 0;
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
  const worktreeCount = worktrees.count;
  const scheduleCount = schedules.count;
  const failures = [
    ...(workflow.retry ? ["workflow reviews"] : []),
    ...(decisions?.open.openState === "error" ? ["orchestrator decisions"] : []),
    ...(worktrees.failed ? ["worktrees"] : []),
    ...(schedules.failed ? ["schedules"] : []),
    ...(recipes.error ? ["recipes"] : []),
    ...(personaApprovals.retry ? ["persona approvals"] : []),
  ];
  const checking =
    workflow.checking ||
    decisions?.open.openState === "loading" ||
    worktrees.checking ||
    schedules.checking ||
    personaApprovals.checking ||
    (recipeTarget && recipes.value === undefined);
  const checkNotice = failures.length
    ? "Could not check all " + new Intl.ListFormat("en").format(failures) + "."
    : checking
      ? "Checking inbox…"
      : null;
  const waiting =
    decisionCount +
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
    decisions,
    decisionCount,
    checkNotice,
    recipeTarget,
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

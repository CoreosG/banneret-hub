import { useQuietThreadShell } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import type { RelayTarget } from "./enrolmentStore";
import { useActiveWorkspaceId, useFeature } from "./featuresStore";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { openSetupCard } from "./orchestratorSetupStore";
import { useOrchestrators } from "./orchestratorStore";
import { scopeOf } from "./threadMenu";
import { threadPlace } from "./orchestratorSurface/inWorkspace";
import { ProjectStatusNotice, useProjectStatusProblems } from "./ProjectStatusNotice";
import { APPROVAL_REQUEST_NEEDS_KIND } from "@t3tools/contracts";
import { WorkflowNeeds } from "./WorkflowReview";
import { useWorkflowQuestionNeeds, WorkflowQuestionNeeds } from "./WorkflowQuestionNeeds";
import { WaitingAsks } from "./chat/AgentAskCards";
import { HandoffCards } from "./chat/HandoffCards";
import { JoinRequests } from "./chat/JoinRequests";
// Banneret Hub: Needs you for an Enterprise workspace, from the relay's GET /needs in the order the
// relay returns it (most urgent first). Pages load on request.
import { LocalCallApprovals, useHeldCallCount } from "./CallApprovals";
import { LocalWorktreeNeeds } from "./WorktreeNeeds";
import { RecipeRunNeeds } from "./RecipeRunNeeds";
import { relayKey } from "./enrolmentStore";
import { InboxIcon } from "lucide-react";
import { useState } from "react";

import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { Button } from "../components/ui/button";
import { FeedStatus } from "./FeedParts";
import { offersSection } from "./relayFeed.logic";
import { loadMoreNeeds } from "./relayFeedStore";
import { needsFigure } from "./today.logic";
import { FeedFrame, NeedsRow } from "./TodayRows";
import { PageHeader, SummaryFigure } from "./ui/PageHeader";
import { MovedTaskNeeds } from "./MovedTaskNeeds";
import { QuietLine } from "./ui/QuietLine";
import { Section, SectionEmpty } from "./ui/Section";
import { approvalReceiptItems, useEnterpriseFeed } from "./useEnterpriseFeed";
import { PersonaApprovals, usePersonaApprovals } from "./personas/PersonaApprovals";
import { useWorkspaces } from "./workspacesStore";

function NeedsSetup({ target }: { readonly target: RelayTarget | null }) {
  const scope = target && scopeOf(target.environmentId, target.relayOrigin);
  const on = useFeature(target?.environmentId, scope?.workspaceId ?? null, "orchestrators");
  const main = useOrchestrators((state) => (target ? state.byRelay[relayKey(target)]?.main : null));
  const ref = target && main ? { environmentId: target.environmentId, threadId: main } : null;
  const shell = useQuietThreadShell(ref);
  if (
    !on ||
    !scope ||
    (shell &&
      !isInactiveDesignation(shell) &&
      ref &&
      threadPlace(ref.environmentId, ref.threadId, scope.workspaceId) === "here")
  )
    return null;
  return (
    <Button size="sm" variant="outline" onClick={() => openSetupCard({ kind: "setup", scope })}>
      Set up orchestrator
    </Button>
  );
}

const groups = {
  Questions: ["agent_ask", "chat_ask", "thread_question", "review_question", "agent_question"],
  Mentions: ["mention", "agent_message"],
  Approvals: [APPROVAL_REQUEST_NEEDS_KIND],
  Reviews: [
    "review_request",
    "chat_join_requests",
    "thread_approval",
    "pr_approval",
    "waiting_for_approver",
    "pull_request",
    "promotion",
  ],
};
const filters = ["All", "Questions", "Mentions", "Reviews", "Approvals"] as const;

function NobodyNeedsYou({ title = "Nobody needs you right now." }: { title?: string | undefined }) {
  return (
    <SectionEmpty
      icon={InboxIcon}
      title={title}
      description="Questions, reviews and approvals that wait on you show here."
    />
  );
}
export function NeedsPage() {
  const [selected, setFilter] = useState<(typeof filters)[number]>("All");
  const enterprise = useEnterpriseFeed();
  const held = useHeldCallCount();
  const environmentId = usePrimaryEnvironmentId();
  const workspaceId = useActiveWorkspaceId();
  // Only an Enterprise workspace has a company to join; Default and Solo ones are the person's own.
  const forCompany =
    useWorkspaces().find((workspace) => workspace.id === workspaceId)?.kind === "enterprise";
  const workflowQuestions = useWorkflowQuestionNeeds(workspaceId);
  const count = needsFigure(enterprise?.feed ?? null, held + workflowQuestions.length);
  const setup =
    enterprise?.enrolment.me?.admission === "outside" ? null : (
      <NeedsSetup
        target={
          enterprise?.target ??
          (workspaceId === null && environmentId ? { environmentId, relayOrigin: "" } : null)
        }
      />
    );
  const [loading, setLoading] = useState(false);
  const boardRead = enterprise?.feed.board;
  const personaApprovals = usePersonaApprovals(
    enterprise?.target ?? null,
    enterprise?.feed.personas,
    enterprise?.feed.revision ?? 0,
  );
  const pending = useProjectStatusProblems(
    enterprise &&
      boardRead?.leases &&
      !enterprise.feed.elsewhere?.tasks &&
      boardRead.value?.boards.some(({ board }) => board?.project)
      ? enterprise.target
      : null,
    boardRead?.fetchedAt ?? null,
  );
  const pendingCards = pending.flatMap((pending) => {
    const { boardId, itemId } = pending.projectBoard;
    const board = boardRead?.value?.boards.find(({ id }) => id === boardId)?.board;
    const card = board?.cards.find(
      ({ task, projectItem }) => task.id === pending.taskId && projectItem?.id === itemId,
    );
    return card ? [{ card, pending }] : [];
  });
  if (enterprise === null) {
    return (
      <FeedFrame title="Needs you">
        <PageHeader title="Needs you">{setup}</PageHeader>
        {/* Each local inbox loads independently and renders nothing when empty. */}
        <div className="peer/inbox contents">
          <WorkflowNeeds />
          <WorkflowQuestionNeeds questions={workflowQuestions} />
          <LocalCallApprovals />
          <LocalWorktreeNeeds />
          <MovedTaskNeeds />
        </div>
        {forCompany ? (
          <QuietLine
            fact="No company here yet."
            hint="Choose an Enterprise workspace that this machine has joined to see its company here."
          />
        ) : held === 0 && workflowQuestions.length === 0 ? (
          <Section
            title="Needs you"
            icon={InboxIcon}
            count={0}
            className="peer-not-empty/inbox:hidden"
          >
            <NobodyNeedsYou />
          </Section>
        ) : null}
      </FeedFrame>
    );
  }
  const { feed, workspace, target } = enterprise;
  const projectStatuses = pendingCards.length > 0 && (
    <Section title="Project status" icon={InboxIcon} count={pendingCards.length}>
      <ul className="space-y-2">
        {pendingCards.map(({ card, pending }) => (
          <li key={JSON.stringify([pending.projectBoard.boardId, pending.projectBoard.itemId])}>
            <p>{card.task.title}</p>
            <ProjectStatusNotice
              target={target}
              task={card.task}
              saved={pending}
              {...pending.projectBoard}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
  const personaItems =
    personaApprovals.lists.length +
    personaApprovals.reports.length +
    personaApprovals.memory.length;
  const offersApprovals = feed.approvalRequests || personaItems > 0;
  const filter = selected === "Approvals" && !offersApprovals ? "All" : selected;
  const shownFilters = offersApprovals ? filters : filters.filter((f) => f !== "Approvals");
  if (!offersSection(feed, "needs")) {
    return (
      <FeedFrame title="Needs you" company={workspace.name}>
        <PageHeader title="Needs you">{setup}</PageHeader>
        <>
          <WorkflowNeeds />
          <WorkflowQuestionNeeds questions={workflowQuestions} />
          <LocalCallApprovals />
          <LocalWorktreeNeeds />
          <MovedTaskNeeds />
          {projectStatuses}
          <RecipeRunNeeds key={relayKey(target)} target={target} />
        </>
        <QuietLine fact={`${workspace.name} does not offer Needs you.`} />
      </FeedFrame>
    );
  }
  const matches = (item: { kind: string; personaRequestId?: string | undefined }) =>
    !(item.personaRequestId !== undefined && personaApprovals.ids.has(item.personaRequestId)) &&
    (filter === "All" || groups[filter].includes(item.kind));
  const items = feed.needs?.filter(matches) ?? null;
  const receipts =
    items === null ? [] : approvalReceiptItems(feed.needs ?? [], feed).filter(matches);
  const visibleCount = items?.length ?? 0;
  return (
    <FeedFrame title="Needs you" company={workspace.name}>
      <PageHeader
        title="Needs you"
        summary={
          count === null || count === "0" ? undefined : (
            <>
              <SummaryFigure>
                {count} {count === "1" ? "item" : "items"}
              </SummaryFigure>
              {" listed, most urgent first"}
            </>
          )
        }
      >
        {setup}
      </PageHeader>
      <div className="peer/inbox contents">
        {(filter === "All" || filter === "Reviews") && <WorkflowNeeds />}
        {(filter === "All" || filter === "Questions") && (
          <WorkflowQuestionNeeds questions={workflowQuestions} />
        )}
        {(filter === "All" || filter === "Reviews" || filter === "Approvals") && (
          <LocalCallApprovals />
        )}
        {filter === "All" && (
          <>
            <LocalWorktreeNeeds />
            <MovedTaskNeeds />
            {projectStatuses}
            <RecipeRunNeeds key={relayKey(target)} target={target} />
          </>
        )}
      </div>
      <FeedStatus
        feed={feed}
        company={workspace.name}
        fetchedAt={feed.needsFetchedAt}
        problem={feed.needsProblem}
      />
      <ToggleGroup
        aria-label="Needs you filters"
        value={[filter]}
        onValueChange={(values) => {
          const next = shownFilters.find((f) => f === values[0]);
          if (next) setFilter(next);
        }}
      >
        {shownFilters.map((f) => (
          <Toggle key={f} value={f}>
            {f}
          </Toggle>
        ))}
      </ToggleGroup>
      {(filter === "All" || filter === "Approvals") && (
        <PersonaApprovals target={target} state={personaApprovals} />
      )}
      {items === null ? (
        feed.needsProblem === null && !feed.unreachable ? (
          <QuietLine fact="Loading…" />
        ) : null
      ) : items.length === 0 &&
        receipts.length === 0 &&
        ((held > 0 && (filter === "All" || filter === "Reviews" || filter === "Approvals")) ||
          (workflowQuestions.length > 0 && (filter === "All" || filter === "Questions")) ||
          (pendingCards.length > 0 && filter === "All") ||
          (personaItems > 0 && (filter === "All" || filter === "Approvals"))) ? null : (
        <Section
          title="Needs you"
          icon={InboxIcon}
          className={
            items.length === 0 && receipts.length === 0 ? "peer-not-empty/inbox:hidden" : ""
          }
          {...(visibleCount === 0 && items.length > 0 ? {} : { count: visibleCount })}
        >
          {items.length === 0 && receipts.length === 0 ? (
            <NobodyNeedsYou
              title={filter === "All" ? undefined : "No " + filter.toLowerCase() + " in this list."}
            />
          ) : (
            <ul aria-label="Needs you items">
              {items.map((item) =>
                (item.kind === "review_request" || item.kind === "agent_ask") &&
                feed.chatFlags?.includes("agent_asks") ? (
                  <WaitingAsks
                    key={item.id}
                    item={item}
                    target={target}
                    chatRevision={feed.chatRevision}
                  />
                ) : item.handoffId && feed.chatFlags?.includes("handoffs") ? (
                  <li key={item.id}>
                    <HandoffCards
                      enterprise={enterprise}
                      id={item.handoffId}
                      stalled={item.kind === "handoff_stalled"}
                    />
                  </li>
                ) : item.kind === "chat_join_requests" &&
                  item.conversationId &&
                  feed.chatFlags?.includes("join_requests") ? (
                  <JoinRequests
                    key={item.id}
                    item={item}
                    target={target}
                    people={feed.team?.value?.people}
                    revision={feed.chatRevision}
                  />
                ) : (
                  <NeedsRow
                    asks={feed.chatFlags?.includes("asks")}
                    key={item.id}
                    item={item}
                    target={target}
                  />
                ),
              )}
              {receipts.map((item) => (
                <NeedsRow target={target} key={item.id} item={item} receiptOnly />
              ))}
            </ul>
          )}
        </Section>
      )}
      {feed.needsNextCursor === null ? null : (
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void loadMoreNeeds(target).finally(() => setLoading(false));
            }}
          >
            Load more
          </Button>
        </div>
      )}
    </FeedFrame>
  );
}

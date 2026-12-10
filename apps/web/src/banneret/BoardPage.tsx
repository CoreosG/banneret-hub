import { useProjectBoardActions, useWorkspaceFeatures } from "./featuresStore";
// Banneret Hub: the boards of an Enterprise workspace, drawn from the relay's snapshot `boards` index
// and one `board.<id>` file per board. The relay computes columns, statuses and leases; this page only
// draws them. A switcher picks the board, filters narrow it, and both live in the URL. A card opens its
// Task tab; its menu takes and releases through the server's LeaseService when the boards flag `leases`.
import type { BanneretBoardCard, BanneretBoardEntry, BanneretBoardTask } from "@t3tools/contracts";
import { SquareKanbanIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Link } from "@tanstack/react-router";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { ApprovalLine } from "./ApprovalLine";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { SidebarInset } from "../components/ui/sidebar";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import {
  boardColumns,
  boardIncomplete,
  columnCountsLine,
  columnHint,
  heldBy,
  isMine,
  mineSummary,
  needsRelease,
  prSummary,
  statusCounts,
  taskRef,
  unclaimedAssignees,
  type BoardColumnView,
} from "./board.logic";
import { OfficeChat } from "./offices/OfficeChat";
import { ProjectBoardPicker, ProjectCardFields, projectLeaseContext } from "./ProjectBoardParts";
import {
  ProjectStatusNotice,
  useProjectStatusProblems,
  type SavedProjectStatus,
} from "./ProjectStatusNotice";
import { BoardCardMenu, DraftBoardCardMenu } from "./BoardCardMenu";
import { rememberBoard, rememberedBoard } from "./boardChoice";
import {
  boardSearchFromUrl,
  boardSizeLabel,
  filterCards,
  filterOptions,
  hasFilters,
  pickBoard,
  type BoardSearch,
  type FilterOption,
} from "./boards.logic";
import type { RelayTarget } from "./enrolmentStore";
import { FeedStatus, SourceFailureDetails } from "./FeedParts";
import { rememberFilters } from "./filterMemory";
import { retrySnapshot, useReleaseReasons } from "./relayFeedStore";
import { freeToContinueFirst, freeToContinueLine, isFreeToContinue } from "./lease.logic";
import { LeaseButtons, LeaseNoticeLine, routeMachine, useLeaseCheck } from "./LeaseControls";
import { useLeaseRoute } from "./leaseMachineStore";
import { routeProblem } from "./leaseRoute.logic";
import { useLeaseEntry } from "./leaseStore";
import { offersSection } from "./relayFeed.logic";
import { OwnedElsewhere } from "./OwnedElsewhere";
import { LeaseChip } from "./ui/Chips";
import { PageHeader, SummaryFigure } from "./ui/PageHeader";
import { QuietLine } from "./ui/QuietLine";
import { legendStatuses } from "./ui/status";
import { useNowMs } from "./ui/RelativeTime";
import { StatusLegend } from "./ui/StatusLegend";
import { TaskCard } from "./ui/TaskCard";
import {
  LAYOUT_BOARD_COLUMNS,
  RADIUS_PANEL,
  TEXT_SECTION,
  toneProps,
  type Tone,
} from "./ui/tokens";
import { FilterBox } from "./ui/FilterBox";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import { agentWorkOnTasks } from "./agentActivity.logic";
import { useAgentActivity } from "./useAgentActivity";
import { useOpenTask } from "./useOpenTask";
import { useUrlSearch } from "./useUrlSearch";

const CHECK_TONES: Readonly<Record<string, Tone>> = {
  passing: "ok",
  failing: "error",
  pending: "muted",
};

function PrLine(props: { readonly card: BanneretBoardCard }) {
  const summary = prSummary(props.card.prs);
  if (summary === null) return null;
  const Icon = summary.merged ? PullRequestGlyph.merged : PullRequestGlyph.pullRequest;
  return (
    <span data-pr className="inline-flex flex-wrap items-center gap-1">
      <Icon aria-hidden className="size-3 shrink-0" />
      <span>{summary.label}</span>
      {summary.checks === null ? null : (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span aria-hidden>·</span>
          <span
            data-checks={summary.checks.state}
            {...toneProps(CHECK_TONES[summary.checks.state] ?? "muted", "fg")}
          >
            {summary.checks.label}
          </span>
        </span>
      )}
    </span>
  );
}

/** How long "Taken by you" shows before the snapshot must agree. */
const TAKEN_OVERLAY_MS = 5 * 60_000;

const CHIP =
  "inline-flex min-h-5 max-w-full items-center gap-1 self-start rounded-md border px-1.5 py-0.5 font-medium text-2xs leading-4";

/**
 * A take running from this window, or one it just finished, until the relay's snapshot shows it. The
 * snapshot wins once it agrees or after five minutes.
 */
function useLocalLease(
  target: RelayTarget,
  card: BanneretBoardCard,
  me: string,
): "taking" | "taken" | null {
  const entry = useLeaseEntry(target, card.task.id);
  const nowMs = useNowMs();
  if (entry?.phase.kind === "running" && entry.phase.operation === "take") return "taking";
  const takenAt = entry?.takenAt ?? null;
  return takenAt !== null && nowMs - takenAt < TAKEN_OVERLAY_MS && !heldBy(card, me)
    ? "taken"
    : null;
}

function BoardCard(props: {
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly boardEntry: BanneretBoardEntry | null;
  readonly atWork: boolean;
  readonly leases: boolean;
  readonly claimActions: boolean;
  readonly projectActions: boolean;
  readonly pendingStatuses: readonly SavedProjectStatus[];
  readonly me: string;
  /** Reviewing the person's expired or incomplete claims: the card shows its lease buttons. */
  readonly review: boolean;
  readonly onOpen: ((task: BanneretBoardTask) => void) | undefined;
}) {
  const { card } = props;
  const entry = useLeaseEntry(props.target, card.task.id);
  const draft = card.kind === "draft";
  const project = props.projectActions
    ? projectLeaseContext(props.boardEntry, card, props.me)
    : undefined;
  const saved = props.pendingStatuses.find(
    (row) =>
      row.taskId === card.task.id &&
      row.projectBoard.boardId === project?.selection.boardId &&
      row.projectBoard.itemId === project?.selection.itemId,
  );
  const releasedAt = entry?.status?.lastRelease?.at;
  const lease =
    props.leases && !(project && releasedAt && card.lease && card.lease.since <= releasedAt)
      ? card.lease
      : undefined;
  const ref = taskRef(card.task);
  const localLease = useLocalLease(props.target, card, props.me);
  const local =
    !props.leases || localLease === null ? null : (
      <span
        data-local-lease={localLease}
        className={CHIP}
        {...toneProps(localLease === "taking" ? "info" : "ok", "tint", "edge", "fg")}
      >
        {localLease === "taking" ? "Taking… confirming" : "Taken by you"}
      </span>
    );
  const continues = props.leases && isFreeToContinue(card) ? card.lastRelease : undefined;
  const reasons = useReleaseReasons(props.target);
  // Without leases the relay says nothing about claims, so "not claimed" would be a guess.
  const unclaimed = props.leases && !card.projectItem ? unclaimedAssignees(card) : [];
  const assigned =
    unclaimed.length === 0 ? undefined : (
      <span
        data-testid="assigned-not-claimed"
        className={cn(CHIP, "flex-wrap")}
        {...toneProps("muted", "edge", "fg")}
      >
        assigned · not claimed · <span className="break-all">{unclaimed.join(", ")}</span>
      </span>
    );
  return (
    <li
      data-task-id={card.task.id}
      data-at-work={props.atWork ? "" : undefined}
      data-free-to-continue={continues === undefined ? undefined : ""}
      className="relative"
    >
      <TaskCard
        menu={props.claimActions}
        title={card.task.title}
        status={card.status}
        why={card.statusWhy}
        refLabel={draft ? "Draft" : ref.repo}
        refNumber={draft ? undefined : ref.number}
        showStatus={props.boardEntry?.mode !== "status" || !props.boardEntry.board?.project}
        atWork={props.atWork}
        lease={
          local ??
          (lease === undefined ? (
            continues === undefined ? (
              assigned
            ) : (
              <span
                data-testid="free-to-continue"
                className={CHIP}
                {...toneProps("ok", "tint", "edge", "fg")}
              >
                {freeToContinueLine(continues, reasons)}
              </span>
            )
          ) : (
            <span className="flex flex-wrap items-center gap-1">
              <LeaseChip holder={lease.holder.login} state={lease.state} staleAt={lease.staleAt} />
              {lease.takeover && (
                <span className="text-xs text-muted-foreground">Takeover pending</span>
              )}
            </span>
          ))
        }
        footer={
          card.prs.length === 0 && !card.projectItem ? undefined : (
            <span>
              <ProjectCardFields entry={props.boardEntry} card={card} />
              <PrLine card={card} />
              {card.column === "validating" &&
                card.prs
                  .filter((pr) => pr.state === "open")
                  .map((pr) => (
                    <ApprovalLine key={pr.number} pr={pr} numbered={card.prs.length > 1} />
                  ))}
            </span>
          )
        }
        onOpen={props.onOpen && (() => props.onOpen?.(card.task))}
      />
      <BoardCardMenu
        leases={props.claimActions}
        target={props.target}
        card={card}
        onOpen={props.onOpen}
        project={project}
      />
      {project && (
        <ProjectStatusNotice
          target={props.target}
          task={card.task}
          saved={saved}
          {...project.selection}
        />
      )}
      {draft && props.claimActions && project?.selection.draftRepository && (
        <DraftBoardCardMenu target={props.target} card={card} project={project} />
      )}
      {entry?.notice && (entry.notice.destination || (!props.leases && props.claimActions)) && (
        <p role="status" className="break-words">
          {entry.notice.message}{" "}
          {entry.notice.destination && (
            <Link to="/$environmentId/$threadId" params={entry.notice.destination}>
              Open
            </Link>
          )}
        </p>
      )}
      {props.review && props.leases ? (
        <ClaimReviewActions target={props.target} card={card} project={project} />
      ) : null}
    </li>
  );
}

/**
 * The buttons for one of the person's expired or incomplete claims. They follow the server's
 * `leases.check`, read for these few cards only; Release opens the Release dialog.
 */
function ClaimReviewActions(props: {
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly project?: ReturnType<typeof projectLeaseContext>;
}) {
  const { card, target } = props;
  const route = useLeaseRoute(target, card.task);
  const entry = useLeaseCheck(
    target,
    card.task.id,
    routeMachine(route),
    true,
    undefined,
    props.project?.selection,
  );
  if (route.kind === "loading") return null;
  if (route.kind !== "ready") {
    return (
      <p className="px-1 pt-1 text-muted-foreground text-xs" data-testid="review-off">
        {route.kind === "none"
          ? `Release needs a project on ${route.repo} on one of your machines.`
          : routeProblem(route)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 px-1 pt-1.5" data-testid="claim-review">
      <LeaseButtons
        target={target}
        taskId={card.task.id}
        title={card.task.title}
        route={route}
        entry={entry}
        continues={false}
        project={props.project}
      />
      <LeaseNoticeLine entry={entry} />
    </div>
  );
}

/** An empty column: a narrow strip with its name and 0; the other columns take the width. */
function EmptyColumn(props: { readonly column: BoardColumnView }) {
  const { column } = props;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <section
            aria-label={`${column.title}, no tasks`}
            data-column-empty=""
            className="flex min-h-0 flex-col items-center border bg-muted py-3"
            {...RADIUS_PANEL}
          />
        }
      >
        <h2 data-slot="column-strip-label" className="text-muted-foreground" {...TEXT_SECTION}>
          {column.title} · <span data-count>0</span>
        </h2>
      </TooltipTrigger>
      <TooltipPopup>Nothing in {column.title} right now.</TooltipPopup>
    </Tooltip>
  );
}

function BoardColumn(props: {
  readonly target: RelayTarget;
  readonly column: BoardColumnView;
  readonly boardEntry: BanneretBoardEntry | null;
  readonly atWork: ReadonlySet<string>;
  readonly leases: boolean;
  readonly claimActions: boolean;
  readonly projectActions: boolean;
  readonly pendingStatuses: readonly SavedProjectStatus[];
  readonly me: string;
  readonly review: boolean;
  readonly onOpen: ((task: BanneretBoardTask) => void) | undefined;
}) {
  const { column } = props;
  const hint =
    props.boardEntry?.mode === "status" && props.boardEntry.board?.project
      ? undefined
      : columnHint(column.id);
  if (column.cards.length === 0) return <EmptyColumn column={column} />;
  return (
    <section
      aria-label={column.title}
      className="flex min-h-0 flex-col border bg-muted"
      {...RADIUS_PANEL}
    >
      <header className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <h2 className="min-w-0 truncate" {...TEXT_SECTION}>
          {column.title}
        </h2>
        <span
          data-count
          className="rounded-full bg-accent px-1.5 font-medium text-2xs text-muted-foreground tabular-nums"
        >
          {column.cards.length}
        </span>
        {hint === undefined ? null : (
          <span className="ml-auto hidden min-w-0 truncate text-muted-foreground text-xs 2xl:inline">
            {hint}
          </span>
        )}
      </header>
      <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {(props.leases && column.id === "free"
          ? freeToContinueFirst(column.cards)
          : column.cards
        ).map((card) => (
          <BoardCard
            key={card.task.id}
            target={props.target}
            card={card}
            boardEntry={props.boardEntry}
            atWork={props.atWork.has(card.task.id)}
            leases={props.leases}
            claimActions={props.claimActions}
            projectActions={props.projectActions}
            pendingStatuses={props.pendingStatuses}
            me={props.me}
            review={props.review}
            onOpen={card.kind === "draft" ? undefined : props.onOpen}
          />
        ))}
      </ul>
    </section>
  );
}

/** Full width: the columns take the page and each scrolls on its own. */
function BoardFrame(props: { readonly company?: string; readonly children: ReactNode }) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          {props.company === undefined ? null : (
            <>
              <span className="truncate text-muted-foreground">{props.company}</span>
              <span aria-hidden className="text-muted-foreground">
                /
              </span>
            </>
          )}
          <span className="font-medium">Board</span>
        </span>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pt-6 pb-8">
        {props.children}
      </div>
    </SidebarInset>
  );
}

const tasksLabel = (count: number) => (count === 1 ? "1 task." : `${count} tasks.`);

/** Mine: held by or assigned to the person. Review: only their expired or incomplete claims. */
type MineView = "mine" | "review";

/** The "any" choice of a filter; no repository, login or status token is ever `*`. */
const ANY = "*";

/** One filter as a compact select: "Repo: any" or the chosen value. */
function FilterSelect(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly options: ReadonlyArray<FilterOption>;
  readonly onChange: (value: string | undefined) => void;
}) {
  const items = [
    { value: ANY, label: `${props.label}: any` },
    ...props.options.map((option) => ({
      value: option.value,
      label: `${props.label}: ${option.label}`,
    })),
  ];
  return (
    <Select
      value={props.value ?? ANY}
      onValueChange={(value) => props.onChange(value === null || value === ANY ? undefined : value)}
      items={items}
    >
      <SelectTrigger
        size="sm"
        aria-label={`Filter by ${props.label.toLowerCase()}`}
        className="w-auto min-w-28"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** The board switcher: each board with its size. Hidden while the relay has one board. */
function BoardSwitcher(props: {
  readonly boards: ReadonlyArray<BanneretBoardEntry>;
  readonly active: BanneretBoardEntry;
  readonly onPick: (id: string) => void;
}) {
  if (props.boards.length < 2) return null;
  if (props.boards.some(({ source }) => source.kind === "project"))
    return <ProjectBoardPicker {...props} />;
  return (
    <Select
      value={props.active.id}
      onValueChange={(value) => {
        if (value !== null) props.onPick(value);
      }}
      items={props.boards.map((entry) => ({ value: entry.id, label: entry.title }))}
    >
      <SelectTrigger
        size="sm"
        aria-label="Board"
        data-testid="board-switcher"
        className="w-auto min-w-32"
      >
        <SquareKanbanIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {props.boards.map((entry) => (
          <SelectItem key={entry.id} value={entry.id}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{entry.title}</span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {boardSizeLabel(entry)}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function FilterBar(props: {
  readonly cards: ReadonlyArray<BanneretBoardCard>;
  readonly search: BoardSearch;
  readonly onChange: (
    patch: Partial<Record<keyof BoardSearch, string | undefined>>,
    replace?: boolean,
  ) => void;
}) {
  const options = filterOptions(props.cards, props.search);
  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
      <FilterBox
        label="Filter tasks"
        placeholder="Filter tasks"
        value={props.search.q ?? ""}
        onChange={(q) => props.onChange({ q }, true)}
      />
      <FilterSelect
        label="Repo"
        value={props.search.repo}
        options={options.repos}
        onChange={(repo) => props.onChange({ repo })}
      />
      <FilterSelect
        label="Person"
        value={props.search.person}
        options={options.people}
        onChange={(person) => props.onChange({ person })}
      />
      <FilterSelect
        label="Status"
        value={props.search.status}
        options={options.statuses}
        onChange={(status) => props.onChange({ status })}
      />
      {hasFilters(props.search) ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            props.onChange({ q: undefined, repo: undefined, person: undefined, status: undefined })
          }
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

function leaseDuration(seconds: number) {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

export function BoardPage() {
  const enterprise = useEnterpriseFeed();
  const activeAgents = useAgentActivity(
    enterprise && offersSection(enterprise.feed, "board") ? enterprise.environmentId : null,
  );
  const featureOn = useWorkspaceFeatures(
    enterprise?.environmentId,
    enterprise?.workspace.id ?? null,
  );
  const tasksEnabled = featureOn("tasksAndLeases");
  const projectActionsOn = useProjectBoardActions(enterprise?.target);
  const enrolment = enterprise?.enrolment ?? null;
  const openCompanyTask = useOpenTask(enterprise?.target ?? null);
  const [rawSearch, setSearch] = useUrlSearch();
  // The workspace Mine was chosen in, so switching workspaces falls back to Everyone. Switching
  // boards keeps it: Mine then shows the person's cards on the new board.
  const [mineIn, setMineIn] = useState<{
    readonly workspaceId: string;
    readonly view: MineView;
  } | null>(null);
  const projectRead = enterprise?.feed.board;
  const pendingStatuses = useProjectStatusProblems(
    enterprise &&
      projectRead?.leases &&
      !enterprise.feed.elsewhere?.tasks &&
      projectRead.value?.boards.some(({ board }) => board?.project)
      ? enterprise.target
      : null,
    projectRead?.fetchedAt ?? null,
  );
  if (enterprise === null) {
    return (
      <BoardFrame>
        <PageHeader title="Board" />
        <QuietLine
          fact="No company here yet."
          hint="Choose an Enterprise workspace that this machine has joined to see its company here."
        />
      </BoardFrame>
    );
  }
  const { feed, target, workspace } = enterprise;
  if (!offersSection(feed, "board")) {
    return (
      <BoardFrame company={workspace.name}>
        <PageHeader title="Board" />
        {feed.elsewhere?.tasks ? (
          <OwnedElsewhere capabilities={["tasks"]} />
        ) : (
          <QuietLine fact={`${workspace.name} does not offer a board.`} />
        )}
      </BoardFrame>
    );
  }
  const search = boardSearchFromUrl(rawSearch);
  const read = feed.board;
  const entries = read?.value?.boards ?? [];
  const active = pickBoard(entries, search.board, rememberedBoard(workspace.id));
  const openTask = (task: BanneretBoardTask) => {
    const source = active ? { ...task, boardId: active.id } : task;
    openCompanyTask(source);
  };
  const board = active?.board ?? null;
  const incomplete = board !== null && boardIncomplete(board);
  const readFailed = read?.problem !== undefined || feed.unreachable;
  const leases = tasksEnabled && read?.leases === true;
  const owner = feed.elsewhere?.tasks;
  const claimActions =
    tasksEnabled &&
    featureOn("providerIntegrations") &&
    (owner
      ? featureOn("providerIntegrations") &&
        featureOn("plugins") &&
        owner.owner === "external" &&
        owner.leases !== "unsupported"
      : leases);
  const me = enrolment?.me?.login.trim() ?? "";
  const canFilter = leases && me !== "";
  const view: MineView | null =
    canFilter && mineIn?.workspaceId === workspace.id ? mineIn.view : null;
  const mine = view !== null;
  const review = view === "review";
  const toReview =
    board === null || !canFilter ? [] : board.cards.filter((c) => needsRelease(c, me));
  const viewCards =
    board === null
      ? []
      : review
        ? toReview
        : mine
          ? board.cards.filter((card) => isMine(card, me))
          : board.cards;
  const cards = filterCards(viewCards, search);
  const filtered = hasFilters(search);
  const columns = board === null ? [] : boardColumns(board, cards);
  const { atWork, count: atWorkCount } = agentWorkOnTasks(
    activeAgents,
    cards.map(({ task }) => task),
    read?.atWork ?? [],
    feed.today?.working.items ?? [],
  );
  const counts = statusCounts(cards);
  const statuses = legendStatuses(counts).filter(
    (status) => read?.checked === true || status !== "checked",
  );
  const summary =
    board === null || board.cards.length === 0 ? undefined : mine && !filtered ? (
      <SummaryFigure>{mineSummary(board.cards, me)}</SummaryFigure>
    ) : (
      <>
        <SummaryFigure>{tasksLabel(cards.length)}</SummaryFigure> {columnCountsLine(columns)}
      </>
    );
  const pickBoardId = (id: string) => {
    rememberBoard(workspace.id, id);
    setSearch({ board: id });
  };
  return (
    <BoardFrame company={workspace.name}>
      <PageHeader
        title={active === null || entries.length < 2 ? "Board" : active.title}
        summary={summary}
      >
        {leases && feed.leaseClocks && (
          <span className="text-muted-foreground text-xs">
            Stale after {leaseDuration(feed.leaseClocks.staleSeconds)} · Expires after{" "}
            {leaseDuration(feed.leaseClocks.expirySeconds)}
          </span>
        )}
        {active === null ||
        (board?.project && board.cards.length === 0 && !incomplete && !readFailed) ? null : (
          <BoardSwitcher boards={entries} active={active} onPick={pickBoardId} />
        )}
        {canFilter && (!board?.project || board.cards.length > 0) ? (
          <ToggleGroup
            aria-label="Whose tasks"
            variant="segmented"
            value={[mine ? "mine" : "everyone"]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "mine") setMineIn({ workspaceId: workspace.id, view: "mine" });
              else if (next === "everyone") setMineIn(null);
            }}
          >
            <Toggle value="everyone">Everyone</Toggle>
            <Toggle value="mine">Mine</Toggle>
          </ToggleGroup>
        ) : null}
      </PageHeader>
      <OwnedElsewhere capabilities={["tasks"]} />
      <FeedStatus
        feed={feed}
        company={workspace.name}
        fetchedAt={read?.fetchedAt ?? null}
        problem={read?.problem ?? null}
        sourceFailure={
          incomplete ? (
            <>
              <span>Part of this board could not be read, so it may be incomplete.</span>{" "}
              <SourceFailureDetails lines={board.notMeasured} />
            </>
          ) : active !== null && board === null ? (
            `The ${active.title} board could not be read yet.`
          ) : undefined
        }
        retry={() => retrySnapshot(target)}
      />
      {read?.value != null && entries.length === 0 && !readFailed ? (
        <QuietLine fact="No boards yet." hint="Boards appear here once the relay lists some." />
      ) : active !== null && board === null ? null : board === null ? (
        !readFailed ? (
          <QuietLine fact="Loading…" />
        ) : null
      ) : (
        <>
          {board.cards.length === 0 ? (
            incomplete || readFailed ? null : (
              <QuietLine
                fact="No tasks yet."
                hint="Tasks appear here once the tracker has some."
                action={
                  active && board.project && entries.length > 1 ? (
                    <BoardSwitcher boards={entries} active={active} onPick={pickBoardId} />
                  ) : undefined
                }
              />
            )
          ) : (
            <>
              {(!board.project || filtered || board.cards.length >= 20) && (
                <FilterBar
                  cards={board.cards}
                  search={search}
                  onChange={(patch, replace) => {
                    setSearch(patch, { replace: replace === true });
                    if (active === null) return;
                    const next = { ...search, ...patch };
                    rememberFilters(workspace.id, `board:${active.id}`, {
                      repo: next.repo,
                      person: next.person,
                      status: next.status,
                      q: next.q,
                    });
                  }}
                />
              )}
              {(active?.mode !== "status" || !board.project) && (
                <StatusLegend counts={counts} statuses={statuses} atWorkCount={atWorkCount} />
              )}
              {!review && toReview.length > 0 ? (
                <div
                  role="note"
                  data-testid="claims-nudge"
                  className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                  {...toneProps("warn", "tint", "edge")}
                >
                  <span className="min-w-0 flex-1">
                    {toReview.length === 1
                      ? "1 of your claims is expired or incomplete."
                      : `${toReview.length} of your claims are expired or incomplete.`}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setMineIn({ workspaceId: workspace.id, view: "review" })}
                  >
                    Review your expired claims
                  </Button>
                </div>
              ) : null}
              {review ? (
                <div
                  data-testid="claims-review"
                  className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                >
                  <span className="min-w-0 flex-1 text-muted-foreground">
                    {cards.length === 0
                      ? "No expired or incomplete claims of yours left."
                      : "Your expired and incomplete claims. Release each one, or finish it."}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setMineIn({ workspaceId: workspace.id, view: "mine" })}
                  >
                    Show all of mine
                  </Button>
                </div>
              ) : filtered && cards.length === 0 ? (
                <QuietLine
                  fact="No tasks match these filters."
                  hint="Clear a filter to see more of this board."
                />
              ) : mine && cards.length === 0 ? (
                <QuietLine
                  fact="Nothing of yours here."
                  hint="Tasks you take or are assigned appear here."
                />
              ) : null}
              <OfficeChat key={workspace.id} enterprise={enterprise} board={active?.id}>
                <div className="min-h-0 flex-1" {...LAYOUT_BOARD_COLUMNS}>
                  {columns.map((column) => (
                    <BoardColumn
                      key={column.id}
                      target={enterprise.target}
                      column={column}
                      boardEntry={active}
                      atWork={atWork}
                      leases={leases}
                      claimActions={claimActions}
                      projectActions={projectActionsOn && claimActions && !owner}
                      pendingStatuses={pendingStatuses}
                      me={me}
                      review={review}
                      onOpen={tasksEnabled ? openTask : undefined}
                    />
                  ))}
                </div>
              </OfficeChat>
            </>
          )}
        </>
      )}
    </BoardFrame>
  );
}

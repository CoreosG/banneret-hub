// Banneret Hub: Today for an Enterprise workspace, drawn from the relay's GET /today. Needs you and
// Stuck on the left, Working now and Shipped on the right, Health tiles below. An empty block
// collapses into one quiet line. A shared notice covers missing source data.
import {
  allBoardCards,
  type BanneretBoards,
  type BanneretFeedNotMeasured,
  type BanneretFeedToday,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  ActivityIcon,
  ChevronDownIcon,
  HeartPulseIcon,
  InboxIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { ScrollArea } from "../components/ui/scroll-area";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useActiveFeature } from "./featuresStore";
import { useInboxSummary } from "./useInboxSummary";
import { FeedStatus, ReloadButton, SourceFailureDetails } from "./FeedParts";
import { offersSection } from "./relayFeed.logic";
import { refreshApprovalFeeds, refreshToday, retrySnapshot } from "./relayFeedStore";
import { OwnedElsewhere } from "./OwnedElsewhere";
import {
  blockView,
  healthSummary,
  sourceName,
  splitStuck,
  stuckBoards,
  stuckOnBoard,
  todayCounts,
  type TodayCounts,
} from "./today.logic";
import { AlarmRow, FeedFrame, NeedsRow, ShippedRow, StuckRow, WorkingRow } from "./TodayRows";
import { readLocalApi } from "../localApi";
import { HealthTile } from "./ui/HealthTile";
import { PageHeader, SummaryFigure } from "./ui/PageHeader";
import { QuietLine } from "./ui/QuietLine";
import { useNowMs } from "./ui/RelativeTime";
import { Section, SectionRow } from "./ui/Section";
import { LAYOUT_HEALTH_TILES, LAYOUT_TODAY_COLUMNS, TYPE } from "./ui/tokens";
import { approvalReceiptItems, useEnterpriseFeed } from "./useEnterpriseFeed";
import { workingAgentRows, type WorkingRowItem } from "./agentActivity.logic";
import { useAgentActivity } from "./useAgentActivity";

/** The Feed page's frame. Today and Needs you use `FeedFrame`. */
export function FeedPage(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="font-medium text-sm">{props.title}</h1>
      </WorkspacePageHeader>
      <ScrollArea className="min-h-0 flex-1">
        <WorkspacePageContainer className="gap-4">{props.children}</WorkspacePageContainer>
      </ScrollArea>
    </SidebarInset>
  );
}

export function NotJoinedNote() {
  return (
    <p className="text-muted-foreground text-sm">
      Choose an Enterprise workspace that this machine has joined to see its company here.
    </p>
  );
}

/** "2 need you · 3 stuck · 4 shipped since your last visit". */
function Summary(props: { readonly counts: TodayCounts }) {
  const { needs, stuck, shipped, sinceVisit } = props.counts;
  const work = [
    stuck === null ? null : `${stuck} stuck`,
    shipped === null ? null : `${shipped} shipped${sinceVisit ? " since your last visit" : ""}`,
  ].filter((part) => part !== null);
  return (
    <>
      {needs === null ? null : (
        <SummaryFigure>
          {needs} {needs === "1" ? "needs" : "need"} you
        </SummaryFigure>
      )}
      {needs !== null && work.length > 0 ? " · " : null}
      {work.join(" · ")}
    </>
  );
}

/**
 * One Today block: its rows in a section, or a quiet line when the sources have answered.
 */
function Block(props: {
  readonly title: string;
  readonly icon: LucideIcon;
  readonly items: ReadonlyArray<unknown>;
  /** The figure beside the title when it differs from the rows shown. */
  readonly count?: number | string | null;
  readonly state: string;
  readonly notMeasured: ReadonlyArray<BanneretFeedNotMeasured>;
  readonly empty: { readonly fact: string; readonly hint: ReactNode };
  readonly attention?: boolean;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const view = props.count ? "rows" : blockView(props);
  if (view === "empty") {
    return (
      <QuietLine
        icon={props.icon}
        fact={props.empty.fact}
        hint={props.empty.hint}
        action={props.action}
      />
    );
  }
  if (view === "not_measured") return null;
  return (
    <Section
      title={props.title}
      icon={props.icon}
      count={props.count === undefined ? props.items.length : props.count || undefined}
      attention={props.attention ?? false}
      action={props.action}
    >
      {props.children}
    </Section>
  );
}

const stuckKey = (item: BanneretFeedToday["stuck"]["items"][number]) =>
  `${item.rules.join(",")}:${item.since}:${item.task?.title ?? item.subject?.repo ?? ""}:${item.subject?.job?.name ?? ""}:${item.subject?.run?.name ?? ""}`;

/**
 * Stuck: items older than the relay's cutoff fold into one line that opens in place, and a company
 * with several boards can narrow the list to one. The filter is derived, so a board that goes away
 * falls back to "All boards" rather than hiding items.
 */
function StuckBlock(props: {
  readonly stuck: BanneretFeedToday["stuck"];
  readonly boards: BanneretBoards | null;
  readonly cached: boolean;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const nowMs = useNowMs();
  const boards = stuckBoards(props.boards);
  const board = boards.some((entry) => entry.id === chosen) ? chosen : null;
  const shown =
    board === null ? props.stuck.items : stuckOnBoard(props.stuck.items, props.boards, board);
  const { recent, older } = splitStuck(shown, props.stuck.foldAfterSeconds, nowMs);
  return (
    <Block
      title="Stuck"
      icon={TriangleAlertIcon}
      attention
      items={props.stuck.items}
      count={shown.length}
      state={props.stuck.state}
      notMeasured={props.stuck.notMeasured}
      empty={{
        fact: "Nothing is stuck.",
        hint: "Failing checks, red branches and quiet claims show here.",
      }}
      action={
        boards.length === 0 ? undefined : (
          <select
            aria-label="Board"
            className="h-7 rounded-md border bg-card px-1.5 text-xs"
            value={board ?? ""}
            onChange={(event) => setChosen(event.target.value === "" ? null : event.target.value)}
          >
            <option value="">All boards</option>
            {boards.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title}
              </option>
            ))}
          </select>
        )
      }
    >
      {shown.length === 0 ? (
        <p className={`${TYPE.meta} px-2.5 py-2`}>
          {props.cached
            ? "No stuck items on this board in the last update."
            : "Nothing is stuck on this board."}
        </p>
      ) : (
        <>
          <ul aria-label="Stuck items">
            {recent.map((item) => (
              <StuckRow key={stuckKey(item)} item={item} />
            ))}
          </ul>
          {older.length === 0 ? null : (
            <>
              <SectionRow aria-expanded={open} onSelect={() => setOpen((current) => !current)}>
                <span className="text-muted-foreground text-sm">
                  {open
                    ? "Hide older items"
                    : `${older.length} older ${older.length === 1 ? "item" : "items"}`}
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className={cn("size-3.5 text-muted-foreground", open && "rotate-180")}
                />
              </SectionRow>
              {open ? (
                <ul aria-label="Older stuck items">
                  {older.map((item) => (
                    <StuckRow key={stuckKey(item)} item={item} />
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </>
      )}
    </Block>
  );
}

function WorkingNowBlock(props: {
  readonly rows: ReadonlyArray<WorkingRowItem>;
  readonly source: BanneretFeedToday["working"] | undefined;
}) {
  return (
    <Block
      title="Working now"
      icon={ActivityIcon}
      items={props.rows}
      state={props.source?.state ?? "not_measured"}
      notMeasured={props.source?.notMeasured ?? []}
      empty={{
        fact: "No agent is working right now.",
        hint: "Agents that are working, or waiting on someone, show here.",
      }}
    >
      <ul aria-label="Working now items">
        {props.rows.map((item, index) => (
          <WorkingRow key={item.deepLink?.threadId ?? index} item={item} />
        ))}
      </ul>
    </Block>
  );
}

export function TodayPage() {
  const enabled = useActiveFeature("today");
  const enterprise = useEnterpriseFeed();
  const {
    held,
    decisionCount,
    workflowQuestions,
    workflowPending,
    personaCount,
    checkNotice,
    recipeCount,
    worktreeCount,
    scheduleCount,
    pendingCards,
    count: needs,
  } = useInboxSummary(enterprise);
  const environmentId = enterprise?.environmentId ?? null;
  const relayOrigin = enterprise?.target.relayOrigin ?? null;
  const activeAgents = useAgentActivity(
    enabled && enterprise && offersSection(enterprise.feed, "today") ? enterprise.target : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening Today (of this workspace's company) is the one read that counts as a visit
  useEffect(() => {
    if (enabled && environmentId !== null && relayOrigin !== null) {
      void refreshToday({ environmentId, relayOrigin }, true);
    }
  }, [enabled, environmentId, relayOrigin]);

  if (!enabled)
    return (
      <FeedFrame title="Today">
        <QuietLine
          fact="Today is off in this workspace."
          action={
            <Link to="/settings/banneret" hash="today">
              Banneret settings
            </Link>
          }
        />
      </FeedFrame>
    );

  if (enterprise === null) {
    return (
      <FeedFrame title="Today">
        <PageHeader title="Today" />
        <QuietLine
          fact="No company here yet."
          hint="Choose an Enterprise workspace that this machine has joined to see its company here."
        />
      </FeedFrame>
    );
  }
  const { feed, workspace } = enterprise;
  const today = feed.today;
  if (!offersSection(feed, "today")) {
    return (
      <FeedFrame title="Today" company={workspace.name}>
        <PageHeader title="Today" />
        <QuietLine fact={`${workspace.name} does not offer Today.`} />
      </FeedFrame>
    );
  }

  const working = workingAgentRows(
    activeAgents,
    today?.working.items ?? [],
    allBoardCards(feed.board?.value).map(({ task }) => task),
  );
  const cached = feed.unreachable || feed.todayProblem !== null;
  const workingBlock =
    !cached || working.length > 0 ? (
      <WorkingNowBlock rows={working} source={today?.working} />
    ) : null;
  const counts = todayCounts(today, needs, feed.sinceVisit);
  const health = feed.sections.includes("health") ? today?.health : undefined;
  const healthItems = health?.items.filter(({ state }) => state !== "not_measured") ?? [];
  const unchecked =
    health?.items
      .filter(({ state }) => state === "not_measured")
      .map((item) => ({
        source: item.source,
        label: item.label,
        reason: "never_read",
        since: item.observedAt ?? "",
      })) ?? [];
  const blocks = today ? [today.needsYou, today.stuck, today.working, today.shipped, health] : [];
  const unread = [...blocks.flatMap((block) => block?.notMeasured ?? []), ...unchecked];
  const incomplete = unread.length > 0 || blocks.some((block) => block?.state === "not_measured");
  const refresh = async () => {
    await Promise.all([refreshApprovalFeeds(enterprise.target), retrySnapshot(enterprise.target)]);
  };
  let body: ReactNode = null;
  if (today === null) {
    const loading =
      feed.todayProblem === null && !feed.unreachable ? <QuietLine fact="Loading…" /> : null;
    body =
      working.length === 0 ? (
        loading
      ) : (
        <div {...LAYOUT_TODAY_COLUMNS}>
          <div>{loading}</div>
          <div>{workingBlock}</div>
        </div>
      );
  } else {
    const healthWarnings = healthSummary(healthItems);
    const healthTiles = !health
      ? []
      : [
          ...health.alarms.map((alarm) => (
            <AlarmRow key={JSON.stringify([alarm.sourceId, alarm.id])} alarm={alarm} />
          )),
          ...healthItems.map((item) => (
            <li key={JSON.stringify(["item", item.source, item.id])} className="min-w-0">
              <HealthTile
                label={sourceName(item.label, item.source, item.id)}
                state={item.state}
                summary={item.summary}
                observedAt={item.observedAt ?? undefined}
              />
            </li>
          )),
        ];
    const receipts = approvalReceiptItems(today.needsYou.items, feed);
    body = (
      <>
        <div {...LAYOUT_TODAY_COLUMNS}>
          <div>
            {today.needsYou.state !== "off" || counts.needs !== null ? (
              <Block
                title="Needs you"
                icon={InboxIcon}
                items={[...today.needsYou.items, ...receipts]}
                count={counts.needs}
                state={today.needsYou.state}
                notMeasured={today.needsYou.notMeasured}
                empty={{
                  fact:
                    checkNotice ??
                    (cached ? "No requests in the last update." : "No company requests right now."),
                  hint: offersSection(feed, "needs") ? (
                    <Link to="/needs" className="inline-block text-primary hover:underline">
                      Open inbox
                    </Link>
                  ) : (
                    "Questions, reviews and approvals show here."
                  ),
                }}
                action={
                  counts.needs !== null ? (
                    <Link
                      to="/needs"
                      className="text-muted-foreground text-xs hover:text-foreground"
                    >
                      See all
                    </Link>
                  ) : undefined
                }
              >
                <ul aria-label="Needs you items" className="empty:hidden">
                  {today.needsYou.items.map((item) => (
                    <NeedsRow
                      asks={enterprise.feed.chatFlags?.includes("asks")}
                      target={enterprise.target}
                      key={item.id}
                      item={item}
                    />
                  ))}
                  {receipts.map((item) => (
                    <NeedsRow target={enterprise.target} key={item.id} item={item} receiptOnly />
                  ))}
                </ul>
                {checkNotice && <p className={`${TYPE.meta} px-2.5 py-2`}>{checkNotice}</p>}
                {decisionCount > 0 && (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {decisionCount === 1
                      ? "1 orchestrator decision needs your review."
                      : `${decisionCount} orchestrator decisions need your review.`}
                  </p>
                )}
                {held > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {held === 1
                      ? "1 tool call needs your approval."
                      : `${held} tool calls need your approval.`}
                  </p>
                ) : null}
                {pendingCards.length > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {pendingCards.length === 1
                      ? "1 project status update needs a retry."
                      : `${pendingCards.length} project status updates need a retry.`}
                  </p>
                ) : null}
                {worktreeCount > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {worktreeCount === 1
                      ? "1 worktree needs your review."
                      : `${worktreeCount} worktrees need your review.`}
                  </p>
                ) : null}
                {scheduleCount > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {scheduleCount === 1
                      ? "1 schedule still points to a moved thread."
                      : `${scheduleCount} schedules still point to moved threads.`}
                  </p>
                ) : null}
                {recipeCount > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {recipeCount === 1
                      ? "1 recipe needs your review."
                      : `${recipeCount} recipes need your review.`}
                  </p>
                ) : null}
                {personaCount > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {personaCount === 1
                      ? "1 persona approval needs your review."
                      : `${personaCount} persona approvals need your review.`}
                  </p>
                ) : null}
                {workflowPending ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    Your weekly workflow review is ready.
                  </p>
                ) : null}
                {workflowQuestions.length > 0 ? (
                  <p className={`${TYPE.meta} px-2.5 py-2`}>
                    {workflowQuestions.length === 1
                      ? "1 workflow question waits for your answer."
                      : `${workflowQuestions.length} workflow questions wait for your answer.`}
                  </p>
                ) : null}
              </Block>
            ) : null}
            {(!cached || today.stuck.items.length > 0) && (
              <StuckBlock cached={cached} stuck={today.stuck} boards={feed.board?.value ?? null} />
            )}
          </div>
          <div>
            {workingBlock}
            {(!cached || today.shipped.items.length > 0) && (
              <Block
                title="Shipped"
                icon={PullRequestGlyph.merged}
                items={today.shipped.items}
                state={today.shipped.state}
                notMeasured={today.shipped.notMeasured}
                empty={
                  !feed.sinceVisit
                    ? { fact: "Nothing shipped yet.", hint: "Merged pull requests show here." }
                    : {
                        fact: "Nothing shipped since your last visit.",
                        hint: "Merged pull requests show here.",
                      }
                }
              >
                <ul aria-label="Shipped items">
                  {today.shipped.items.map((item) => (
                    <ShippedRow key={`${item.pr.url}:${item.mergedAt}`} item={item} />
                  ))}
                </ul>
              </Block>
            )}
          </div>
        </div>
        {!health ? (
          <OwnedElsewhere capabilities={["health"]} />
        ) : healthTiles.length === 0 &&
          (cached ||
            health.notMeasured.length > 0 ||
            unchecked.length > 0 ||
            health.state === "not_measured") ? null : healthTiles.length === 0 ? (
          <QuietLine
            icon={HeartPulseIcon}
            fact="Health has nothing to show yet."
            hint="Checks this relay runs show here as tiles."
          />
        ) : (
          <Section
            title="Health"
            icon={HeartPulseIcon}
            count={healthTiles.length}
            action={
              healthWarnings === null ? undefined : (
                <span className={TYPE.meta}>{healthWarnings}</span>
              )
            }
          >
            <ul aria-label="Health" {...LAYOUT_HEALTH_TILES}>
              {healthTiles}
            </ul>
          </Section>
        )}
      </>
    );
  }

  return (
    <FeedFrame title="Today" company={workspace.name}>
      <PageHeader
        title="Today"
        summary={
          counts.needs === null && counts.stuck === null && counts.shipped === null ? undefined : (
            <Summary counts={counts} />
          )
        }
      >
        {incomplete || feed.todayProblem !== null || feed.unreachable ? null : (
          <ReloadButton label="Refresh" reload={refresh} />
        )}
      </PageHeader>
      <FeedStatus
        feed={feed}
        company={workspace.name}
        fetchedAt={feed.todayFetchedAt}
        problem={feed.todayProblem}
        sourceFailure={
          incomplete ? (
            <>
              Some sources on Today could not be read. <SourceFailureDetails lines={unread} />
            </>
          ) : undefined
        }
        retry={refresh}
      />
      {feed.dashboards?.length ? (
        <nav aria-label="Dashboards" className="flex flex-wrap gap-3">
          {feed.dashboards.map((d) => (
            <button
              type="button"
              className="text-sm hover:underline"
              key={d.id}
              onClick={() =>
                void readLocalApi()
                  ?.shell.openExternal(d.url)
                  .catch(() => undefined)
              }
            >
              {d.group ? d.group + " / " : ""}
              {d.title}
            </button>
          ))}
        </nav>
      ) : null}
      {body}
    </FeedFrame>
  );
}

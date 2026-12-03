// Banneret Hub: Today for an Enterprise workspace, drawn from the relay's GET /today. Needs you and
// Stuck on the left, Working now and Shipped on the right, Health tiles below. An empty block
// collapses into one quiet line; a block that is not measured says why.
import type {
  BanneretBoards,
  BanneretFeedNotMeasured,
  BanneretFeedToday,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  ActivityIcon,
  ChevronDownIcon,
  HeartPulseIcon,
  InboxIcon,
  type LucideIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import { ScrollArea } from "../components/ui/scroll-area";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useActiveFeature } from "./featuresStore";
import { FeedStatus } from "./FeedParts";
import { notMeasuredReason, offersSection } from "./relayFeed.logic";
import { refreshToday } from "./relayFeedStore";
import { OwnedElsewhere } from "./OwnedElsewhere";
import {
  blockView,
  healthSummary,
  sourceName,
  splitStuck,
  stuckBoards,
  stuckOnBoard,
  todayCounts,
  workingNow,
  type TodayCounts,
} from "./today.logic";
import {
  AlarmRow,
  FeedFrame,
  NeedsRow,
  NotMeasuredLines,
  ShippedRow,
  StuckRow,
  WorkingRow,
} from "./TodayRows";
import { readLocalApi } from "../localApi";
import { HealthTile } from "./ui/HealthTile";
import { PageHeader, SummaryFigure } from "./ui/PageHeader";
import { QuietLine } from "./ui/QuietLine";
import { useNowMs } from "./ui/RelativeTime";
import { Section, SectionRow } from "./ui/Section";
import { humanizeWord } from "./ui/status";
import { LAYOUT_HEALTH_TILES, LAYOUT_TODAY_COLUMNS, TYPE } from "./ui/tokens";
import { approvalReceiptItems, useEnterpriseFeed } from "./useEnterpriseFeed";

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
  return (
    <>
      <SummaryFigure>
        {needs} {needs === "1" ? "needs" : "need"} you
      </SummaryFigure>
      {` · ${stuck} stuck · ${shipped} shipped`}
      {sinceVisit ? " since your last visit" : null}
    </>
  );
}

/**
 * One Today block: its rows in a section, or a quiet line. Not measured is never shown as empty:
 * the line names each source and why.
 */
function Block(props: {
  readonly title: string;
  readonly icon: LucideIcon;
  readonly items: ReadonlyArray<unknown>;
  /** The figure beside the title when it differs from the rows shown. */
  readonly count?: number;
  readonly notMeasured: ReadonlyArray<BanneretFeedNotMeasured>;
  readonly empty: { readonly fact: string; readonly hint: string };
  readonly attention?: boolean;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const view = blockView(props);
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
  if (view === "not_measured") {
    return (
      <QuietLine
        icon={props.icon}
        fact={`${props.title} is not measured.`}
        hint={<NotMeasuredLines lines={props.notMeasured} />}
        action={props.action}
      />
    );
  }
  return (
    <Section
      title={props.title}
      icon={props.icon}
      count={props.count ?? props.items.length}
      attention={props.attention ?? false}
      action={props.action}
    >
      {props.children}
      {props.notMeasured.length === 0 ? null : (
        <p className={`${TYPE.meta} px-2.5 pt-1 pb-2`}>
          <NotMeasuredLines lines={props.notMeasured} />
        </p>
      )}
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
        <p className={`${TYPE.meta} px-2.5 py-2`}>Nothing is stuck on this board.</p>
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

function RefreshButton(props: { readonly target: Parameters<typeof refreshToday>[0] }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        // Not a visit: only opening Today moves "since your last visit".
        void refreshToday(props.target, false).finally(() => setBusy(false));
      }}
    >
      <RefreshCwIcon aria-hidden />
      Refresh
    </Button>
  );
}

export function TodayPage() {
  const enabled = useActiveFeature("today");
  const enterprise = useEnterpriseFeed();
  const environmentId = enterprise?.environmentId ?? null;
  const relayOrigin = enterprise?.target.relayOrigin ?? null;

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

  let body: ReactNode = null;
  if (today === null) {
    if (feed.todayProblem === null && !feed.unreachable) body = <QuietLine fact="Loading…" />;
  } else {
    const working = workingNow(today.working.items);
    const health = feed.sections.includes("health") ? today.health : undefined;
    const healthTiles = !health
      ? []
      : [
          ...health.alarms.map((alarm) => (
            <AlarmRow key={JSON.stringify([alarm.sourceId, alarm.id])} alarm={alarm} />
          )),
          ...health.items.map((item) => (
            <li key={JSON.stringify(["item", item.source, item.id])} className="min-w-0">
              <HealthTile
                label={sourceName(item.label, item.source, item.id)}
                state={item.state}
                summary={item.summary}
                observedAt={item.observedAt}
              />
            </li>
          )),
          ...health.notMeasured.map((line) => (
            <li key={`nm:${line.source}:${line.since}`} className="min-w-0" data-not-measured="">
              <HealthTile
                label={sourceName(line.label, line.source)}
                state="not_measured"
                summary={line.detail ?? `${humanizeWord(notMeasuredReason(line.reason))}.`}
                observedAt={line.since}
                timePrefix="Off"
                timeKind="duration"
              />
            </li>
          )),
        ];
    const receipts = approvalReceiptItems(today.needsYou.items, feed);
    body = (
      <>
        <div {...LAYOUT_TODAY_COLUMNS}>
          <div>
            <Block
              title="Needs you"
              icon={InboxIcon}
              items={[...today.needsYou.items, ...receipts]}
              count={today.needsYou.items.length}
              notMeasured={today.needsYou.notMeasured}
              empty={{
                fact: "Nobody needs you right now.",
                hint: "Questions, reviews and approvals show here.",
              }}
              action={
                today.needsYou.items.length > 0 && offersSection(feed, "needs") ? (
                  <Link to="/needs" className="text-muted-foreground text-xs hover:text-foreground">
                    See all
                  </Link>
                ) : undefined
              }
            >
              <ul aria-label="Needs you items">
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
            </Block>
            <StuckBlock stuck={today.stuck} boards={feed.board?.value ?? null} />
          </div>
          <div>
            <Block
              title="Working now"
              icon={ActivityIcon}
              items={working}
              notMeasured={today.working.notMeasured}
              empty={{
                fact: "No agent is working right now.",
                hint: "Agents that are working, or waiting on someone, show here.",
              }}
            >
              <ul aria-label="Working now items">
                {working.map((item) => (
                  <WorkingRow
                    key={`${item.person.login}:${item.task?.title ?? ""}:${item.deepLink?.environmentId ?? ""}:${item.deepLink?.threadId ?? item.branch ?? ""}`}
                    item={item}
                  />
                ))}
              </ul>
            </Block>
            <Block
              title="Shipped"
              icon={PullRequestGlyph.merged}
              items={today.shipped.items}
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
          </div>
        </div>
        {!health ? (
          <OwnedElsewhere capabilities={["health"]} />
        ) : healthTiles.length === 0 ? (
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
              healthSummary(health.items) === null ? undefined : (
                <span className={TYPE.meta}>{healthSummary(health.items)}</span>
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
          today === null ? undefined : (
            <Summary counts={todayCounts(today, feed, feed.sinceVisit)} />
          )
        }
      >
        <RefreshButton target={enterprise.target} />
      </PageHeader>
      <FeedStatus
        feed={feed}
        company={workspace.name}
        fetchedAt={feed.todayFetchedAt}
        problem={feed.todayProblem}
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

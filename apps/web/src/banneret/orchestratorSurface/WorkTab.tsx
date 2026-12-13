import { readActiveWorkspaceId } from "../featuresStore";
import { useWorkspaceBinding } from "../workspaceScope";
import { threadPlace } from "./inWorkspace";
// Banneret Hub: the Orchestrator surface's Work tab. Sections in the order the person acts on them:
// Needs you (each row only Opens its source), Open items, agents and chats, project orchestrators and
// pull requests. A section with nothing in it is not drawn.
import type { OrchestrationV2RemoteTaskChild, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AtSignIcon,
  BotIcon,
  CircleHelpIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  MessageSquareIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { cn } from "../../lib/utils";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { heldCallHash } from "../heldCallHash";
import { workflowRowSearch } from "../workflowQuestionNeeds.logic";
import { CompanyChatList, type useCompanyChats, type ChatTarget } from "./CompanyChat";
import { OrchestratorIcon } from "./OrchestratorIcon";
import { SourcedOpenItemCard } from "./OpenItemCard";
import type { NeedsRow, NeedsSource } from "./needsYou";
import { SurfaceSection } from "./SurfaceSection";
import { ago, foldFinishedAgents, type WorkRow, type WorkStatus } from "./workModel";
import { useWork } from "./useWork";

/** The icon of a Needs you row, from the relay's kind. */
function needsIcon(kind: string) {
  if (kind === "recipe_draft") return FilePenLineIcon;
  if (/approval|held_call/.test(kind)) return ShieldCheckIcon;
  if (/question|ask/.test(kind)) return CircleHelpIcon;
  if (/mention/.test(kind)) return AtSignIcon;
  if (/message/.test(kind)) return MessageSquareIcon;
  if (/review|pull_request/.test(kind)) return ScanSearchIcon;
  return BotIcon;
}

const STATUS_LOOK: Readonly<Record<WorkStatus, string>> = {
  running: "bg-primary/10 text-primary",
  stuck: "bg-warning/15 text-warning-foreground",
  waiting: "bg-muted text-muted-foreground",
  finished: "bg-success/12 text-success-foreground",
};

function Row(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly meta?: string | undefined;
  readonly label?: string | undefined;
  readonly quote?: string | undefined;
  readonly time?: ReactNode;
  readonly end?: ReactNode;
  readonly onClick?: (() => void) | undefined;
  readonly testId?: string;
}) {
  const body = (
    <>
      <span
        aria-hidden
        className="mt-px flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
      >
        {props.icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {props.label ? (
          <span className="font-semibold text-2xs text-muted-foreground uppercase tracking-wide">
            {props.label}
          </span>
        ) : null}
        <span className="font-medium text-sm leading-4.5">{props.title}</span>
        {props.quote && (
          <q className="line-clamp-2 break-words text-xs text-muted-foreground">{props.quote}</q>
        )}
        {props.meta ? (
          <span className="text-muted-foreground text-xs leading-4">{props.meta}</span>
        ) : null}
        {props.time}
      </span>
      {props.end ? (
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">{props.end}</span>
      ) : null}
    </>
  );
  return props.onClick ? (
    <button
      type="button"
      data-testid={props.testId}
      onClick={props.onClick}
      className="flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      {body}
    </button>
  ) : (
    <div
      data-testid={props.testId}
      className={cn(
        "flex w-full items-start gap-2.5 px-2 py-1.5",
        props.time && "mt-1 rounded-md border border-warning/30 bg-warning/5",
      )}
    >
      {body}
    </div>
  );
}

const StatusPill = ({ status, word }: { status: WorkStatus; word: string }) => (
  <span
    className={cn(
      "inline-flex h-5 items-center gap-1 rounded-full px-2 font-medium text-xs",
      STATUS_LOOK[status],
    )}
  >
    <span aria-hidden className="size-1.5 rounded-full bg-current" />
    {word}
  </span>
);

function AgentRow(props: { readonly row: WorkRow; readonly onClick?: (() => void) | undefined }) {
  const { row } = props;
  return (
    <div style={row.depth > 0 ? { paddingInlineStart: `${row.depth}rem` } : undefined}>
      <Row
        testId="agent-row"
        icon={<BotIcon className="size-3.5" />}
        title={row.title}
        meta={row.meta}
        end={<StatusPill status={row.status} word={row.word} />}
        onClick={props.onClick}
      />
    </div>
  );
}

/** An agent on another machine opens the way the Subagents tab opens it: there, or read through a link. */
function RemoteAgentRow(props: {
  readonly row: WorkRow;
  readonly remote: OrchestrationV2RemoteTaskChild;
  readonly orchestrator: ScopedThreadRef;
}) {
  const opener = useLinkedThreadOpener(props.orchestrator, props.remote, props.row.title);
  const binding = useWorkspaceBinding();
  const open = () => {
    if (
      threadPlace(
        props.remote.environmentId,
        props.remote.threadId,
        readActiveWorkspaceId(binding),
      ) === "other"
    )
      return;
    opener?.open("primary");
  };
  return <AgentRow row={props.row} onClick={opener ? open : undefined} />;
}

export function WorkTab(props: {
  readonly thread: ScopedThreadRef;
  readonly work: ReturnType<typeof useWork>;
  /** Company chat, where this company offers it. */
  readonly chat:
    | (ReturnType<typeof useCompanyChats> & { readonly open: (target: ChatTarget) => void })
    | null;
  readonly folded: ReadonlyArray<string>;
  readonly toggle: (section: string) => void;
}) {
  const navigate = useNavigate();
  const binding = useWorkspaceBinding();
  const { work } = props;
  const open = (source: NeedsSource) => {
    switch (source.kind) {
      case "thread":
        if (
          threadPlace(source.environmentId, source.threadId, readActiveWorkspaceId(binding)) !==
          "here"
        )
          return;
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: source.environmentId, threadId: source.threadId },
          // Two held calls can share a thread: the thread opens at the one this row names.
          ...(source.callId ? { hash: heldCallHash(source.callId) } : {}),
        });
        return;
      case "chat":
        // Inside the surface where company chat shows; the Chats page otherwise.
        if (props.chat)
          props.chat.open({
            id: source.conversationId,
            root: source.threadRootId,
            seq: source.threadRootId ? source.seq : undefined,
          });
        else void navigate({ href: source.href });
        return;
      case "recipeDraft":
        props.chat?.open({ id: source.conversationId, draftId: source.deliveryId });
        return;
      case "link":
        window.open(source.url, "_blank", "noopener,noreferrer");
        return;
      case "workflow":
        void navigate({ to: "/workflows", search: workflowRowSearch(source) });
        return;
      default:
        return;
    }
  };
  const openThread = (environmentId: string, threadId: string) => {
    // A project can move after the row renders. Offline links remain openable.
    if (threadPlace(environmentId, threadId, readActiveWorkspaceId(binding)) === "other") return;
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
  const section = (id: string) => ({
    id,
    folded: props.folded.includes(id),
    onToggle: () => props.toggle(id),
  });
  const updated = work.live.filter((item) => item.updated).length;
  const agents = foldFinishedAgents(work.agents);
  const agentRow = (row: WorkRow) => {
    const { thread, remote } = row;
    return remote ? (
      <RemoteAgentRow key={row.id} row={row} remote={remote} orchestrator={props.thread} />
    ) : (
      <AgentRow
        key={row.id}
        row={row}
        onClick={thread ? () => openThread(thread.environmentId, thread.threadId) : undefined}
      />
    );
  };
  const stuck = work.agents.filter((row) => row.status === "stuck").length;
  const running = work.agents.filter((row) => row.status === "running").length;
  const waiting = work.agents.filter((row) => row.status === "waiting").length;
  const failing = work.prs.filter((pr) => pr.checks === "failing").length;
  const nothing =
    work.needs.length +
      work.live.length +
      work.agents.length +
      work.projects.length +
      work.prs.length +
      (props.chat?.chats.length ?? 0) ===
    0;
  const sourceWord = (row: NeedsRow) =>
    row.source.kind === "elsewhere"
      ? `on ${row.source.machine}`
      : row.source.kind === "gone"
        ? "no longer there"
        : row.source.kind === "unavailable"
          ? "Not available here"
          : null;
  return (
    <>
      {work.openState === "error" ? (
        <p role="status" className="px-2 py-2 text-muted-foreground text-xs">
          Couldn’t refresh open items. Retrying automatically.
        </p>
      ) : nothing && work.openState === "loading" ? (
        <p role="status" className="px-2 py-2 text-muted-foreground text-xs">
          Loading open items…
        </p>
      ) : nothing ? (
        <p
          data-testid="work-empty"
          className="px-6 py-6 text-center text-muted-foreground text-sm leading-4.5"
        >
          No active work. Ask this orchestrator to track an item or delegate a task.
        </p>
      ) : null}
      {work.needs.length > 0 ? (
        <SurfaceSection
          {...section("needs")}
          title="Needs you"
          count={work.needs.length}
          summary={
            props.folded.includes("needs")
              ? `${work.needs.length} waiting`
              : "Open goes to the source"
          }
          warn={props.folded.includes("needs")}
        >
          {work.needs.map((row) => {
            const Icon = needsIcon(row.kind);
            const note = sourceWord(row);
            return (
              <Row
                key={row.id}
                testId="needs-row"
                icon={<Icon className="size-3.5 text-warning-foreground" />}
                label={row.label}
                title={row.title}
                meta={[row.meta, note].filter(Boolean).join(" · ")}
                quote={row.quote}
                time={
                  row.kind === "recipe_draft" ? (
                    <time dateTime={row.at} className="text-xs text-muted-foreground">
                      {ago(row.at, work.now)}
                    </time>
                  ) : undefined
                }
                end={
                  row.source.kind === "elsewhere" ||
                  row.source.kind === "gone" ||
                  row.source.kind === "unavailable" ? null : (
                    <Button size="compact" variant="outline" onClick={() => open(row.source)}>
                      {row.source.kind === "link" ? <ExternalLinkIcon /> : null}
                      Open
                    </Button>
                  )
                }
              />
            );
          })}
        </SurfaceSection>
      ) : null}
      {work.live.length > 0 ? (
        <SurfaceSection
          {...section("items")}
          title="Open items"
          count={work.live.length}
          summary={updated > 0 ? `${updated} updated · newest change first` : "newest change first"}
        >
          <p className="px-2 pb-1.5 text-muted-foreground text-xs leading-4">
            The orchestrator's own tracked work that waits on you. It adds to an item instead of
            asking again. Approvals and questions are in Needs you.
          </p>
          {work.live.map((item) => (
            <SourcedOpenItemCard
              key={item.id}
              environmentId={props.thread.environmentId}
              item={item}
              detail={work.details[item.id]}
              project={
                item.project
                  ? work.projects.find((p) => p.projectId === item.project)?.title
                  : undefined
              }
              onOpen={work.open}
              act={work.act}
            />
          ))}
        </SurfaceSection>
      ) : null}
      {work.agents.length > 0 ? (
        <SurfaceSection
          {...section("agents")}
          title="Agents and chats"
          count={agents.listed.length}
          summary={[
            running && `${running} running`,
            stuck && `${stuck} stuck`,
            waiting && `${waiting} waiting`,
          ]
            .filter(Boolean)
            .join(" · ")}
          warn={stuck > 0}
        >
          {agents.listed.map(agentRow)}
          {agents.finished.length > 0 ? (
            <details className="mt-1">
              <summary className="cursor-pointer px-2 py-1 font-medium text-muted-foreground text-xs">
                {agents.finished.length} finished
              </summary>
              {agents.finished.map(agentRow)}
            </details>
          ) : null}
        </SurfaceSection>
      ) : null}
      {work.projects.length > 0 ? (
        <SurfaceSection
          {...section("projects")}
          title="Project orchestrators"
          count={work.projects.length}
          summary={`${work.projects.filter((p) => p.status === "working").length} working · ${work.projects.filter((p) => p.status === "quiet").length} quiet`}
        >
          {work.projects.map((row) => (
            <Row
              key={row.id}
              testId="project-orchestrator-row"
              icon={<OrchestratorIcon project={{ id: row.projectId }} />}
              title={row.title}
              meta={`${row.agents} ${row.agents === 1 ? "agent" : "agents"} · ${row.lastReportAt ? `last report ${ago(row.lastReportAt, work.now)}` : "no report yet"}`}
              end={
                <span
                  className={cn(
                    "inline-flex h-5 items-center gap-1 rounded-full px-2 font-medium text-xs",
                    row.status === "working" ? STATUS_LOOK.running : STATUS_LOOK.waiting,
                  )}
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-current" />
                  {row.status === "working" ? "Working" : "Quiet"}
                </span>
              }
              onClick={() => openThread(row.environmentId, row.threadId)}
            />
          ))}
        </SurfaceSection>
      ) : null}
      {work.prs.length > 0 ? (
        <SurfaceSection
          {...section("prs")}
          title="Pull requests"
          count={work.prs.length}
          summary={failing > 0 ? `${failing} failing` : ""}
          warn={failing > 0}
        >
          {work.prs.map((pr) => (
            <Row
              key={pr.id}
              testId="pull-request-row"
              icon={<PullRequestGlyph.pullRequest className="size-3.5" />}
              title={`#${pr.number} ${pr.title}`}
              meta={`${pr.repository} · ${pr.state}${pr.draft ? " · draft" : ""}`}
              end={
                pr.checks === "failing" ? (
                  <span
                    className={cn(
                      "inline-flex h-5 items-center rounded-full px-2 font-medium text-xs",
                      STATUS_LOOK.stuck,
                    )}
                  >
                    Failing
                  </span>
                ) : pr.checks === "passing" ? (
                  <span
                    className={cn(
                      "inline-flex h-5 items-center rounded-full px-2 font-medium text-xs",
                      STATUS_LOOK.finished,
                    )}
                  >
                    Passing
                  </span>
                ) : null
              }
              onClick={() => window.open(pr.url, "_blank", "noopener,noreferrer")}
            />
          ))}
        </SurfaceSection>
      ) : null}
      {props.chat && props.chat.chats.length > 0 ? (
        <SurfaceSection
          {...section("chat")}
          title="Company chat"
          count={props.chat.chats.length}
          summary={props.chat.waiting > 0 ? `${props.chat.waiting} unread` : ""}
        >
          <CompanyChatList
            chats={props.chat.chats}
            login={props.chat.login}
            open={props.chat.open}
          />
        </SurfaceSection>
      ) : null}
      <details
        className="border-t border-border/60 px-2 pb-1"
        onToggle={(event) => {
          if (event.currentTarget.open) void work.loadClosed();
        }}
      >
        <summary className="cursor-pointer py-2 font-medium text-muted-foreground text-xs hover:text-foreground">
          Closed items
          {work.closed.length > 0 ? ` · ${work.closed.length}` : ""}
        </summary>
        {work.closedState === "error" ? (
          <div role="alert" className="flex items-center justify-between gap-2 text-xs">
            Couldn’t load closed items.
            <Button size="sm" variant="outline" onClick={() => void work.loadClosed()}>
              Retry
            </Button>
          </div>
        ) : work.closedState === "loading" ? (
          <p role="status" className="text-muted-foreground text-xs">
            Loading closed items…
          </p>
        ) : work.closedState === "ready" && work.closed.length === 0 ? (
          <p className="text-muted-foreground text-xs">No closed items yet.</p>
        ) : null}
        {work.closed.map((item) => (
          <SourcedOpenItemCard
            key={item.id}
            environmentId={props.thread.environmentId}
            item={item}
            detail={work.details[item.id]}
            onOpen={work.open}
            act={work.act}
          />
        ))}
      </details>
    </>
  );
}

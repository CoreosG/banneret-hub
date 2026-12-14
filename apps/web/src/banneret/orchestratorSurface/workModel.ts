// Banneret Hub: the Work tab's agents and chats, project orchestrators and pull requests, read from the
// thread shells this client already has and the Subagents tab's tree. Pure, so the rows and their words are
// tested without a screen.
import type { ThreadPlace } from "./inWorkspace";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import type {
  ThreadSubagentOverviewRow,
  ThreadSubagentsOverview,
} from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import type {
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2TurnItemStatus,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { threadRelationshipStatusLabel } from "../../components/chat/ThreadRelationshipIcon";

export type WorkStatus = "running" | "stuck" | "waiting" | "finished";
const WORK_STATUS_WORD: Readonly<Record<WorkStatus, string>> = {
  running: "Running",
  stuck: "Stuck",
  waiting: "Waiting",
  finished: "Finished",
};

type Shell = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "title"
  | "runtime"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "blockedOnThreadWait"
  | "lineage"
  | "archivedAt"
  | "deletedAt"
  | "updatedAt"
>;

/** A failed or interrupted run is Stuck, a question or approval or a wait is Waiting, a live run Running. */
export function workStatus(shell: Shell): WorkStatus {
  if (shell.hasPendingApprovals || shell.hasPendingUserInput || shell.pendingSubagentRequest)
    return "waiting";
  switch (shell.runtime?.status) {
    case "running":
    case "starting":
    case "preparing":
    case "queued":
      return shell.blockedOnThreadWait === true ? "waiting" : "running";
    case "waiting":
      return "waiting";
    case "failed":
    case "interrupted":
      return "stuck";
    default:
      return "finished";
  }
}

const MINUTE = 60_000;
export function ago(at: string | null | undefined, now: number): string {
  if (at == null) return "";
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms) || ms < MINUTE) return "just now";
  if (ms < 60 * MINUTE) return `${Math.floor(ms / MINUTE)} min ago`;
  if (ms < 24 * 60 * MINUTE) return `${Math.floor(ms / (60 * MINUTE))} h ago`;
  return `${Math.floor(ms / (24 * 60 * MINUTE))} d ago`;
}

export interface WorkRow {
  readonly id: string;
  readonly kind: "agent" | "chat";
  readonly title: string;
  /** The row's colour, its place in the order and in the section's counts. */
  readonly status: WorkStatus;
  /** The status as written: for an agent the Subagents tab's word, for a chat the Work tab's own. */
  readonly word: string;
  readonly meta: string;
  /** How many agents sit between this row and the orchestrator; 0 for the ones it started itself. */
  readonly depth: number;
  /** The thread the row opens; null for a provider's own subagent, which has no thread. */
  readonly thread: { readonly environmentId: string; readonly threadId: string } | null;
  /** Set for an agent that runs on another machine. */
  readonly remote: OrchestrationV2RemoteTaskChild | null;
}

const AGENT_STATUS: Readonly<Record<OrchestrationV2TurnItemStatus, WorkStatus>> = {
  pending: "running",
  running: "running",
  waiting: "waiting",
  failed: "stuck",
  interrupted: "stuck",
  completed: "finished",
  cancelled: "finished",
  idle: "finished",
};

function since(
  status: WorkStatus,
  startedAt: string | null | undefined,
  updatedAt: string | null | undefined,
  now: number,
) {
  return status === "running" && startedAt
    ? `running since ${ago(startedAt, now)}`
    : ago(updatedAt, now);
}

function agentRow(
  agent: Pick<WorkRow, "id" | "title" | "depth" | "thread" | "remote"> & {
    readonly agentStatus: OrchestrationV2TurnItemStatus;
    readonly request: "approval" | "user_input" | null;
    readonly startedAt: string | null;
    readonly updatedAt: string | null;
  },
  now: number,
): WorkRow {
  const { agentStatus, request, startedAt, updatedAt, ...row } = agent;
  const status = request === null ? AGENT_STATUS[agentStatus] : "waiting";
  return {
    ...row,
    kind: "agent",
    status,
    word:
      request === "approval"
        ? "Needs approval"
        : request === "user_input"
          ? "Needs input"
          : threadRelationshipStatusLabel(agentStatus),
    meta: [
      "Agent",
      row.remote ? `on ${row.remote.label}` : "",
      since(status, startedAt, updatedAt, now),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

const iso = (at: DateTime.Utc | null) => (at === null ? null : DateTime.formatIso(at));
const named = (...titles: ReadonlyArray<string | null | undefined>) =>
  formatSubagentDisplayTitle(titles.find((title) => title?.trim())?.trim() ?? "Subagent");

type Tree = Pick<ThreadSubagentsOverview, "rows" | "workflowMemberDescendants">;

/**
 * The Subagents tab's tree as rows, one group per agent the orchestrator started itself: that agent,
 * then everything under it, workflow members included.
 */
function agentGroups(
  tree: Tree,
  shells: ReadonlyArray<Shell>,
  environmentId: string,
  now: number,
): WorkRow[][] {
  const here = (threadId: string | null) =>
    threadId === null ? null : { environmentId, threadId };
  const toRows = (node: ThreadSubagentOverviewRow, depth: number): WorkRow[] => {
    const { subagent, childShell, workflowGroup } = node;
    const remote = subagent?.remoteChild ?? null;
    const there =
      remote &&
      shells.find(
        (shell) => shell.environmentId === remote.environmentId && shell.id === remote.threadId,
      );
    const row = agentRow(
      {
        id: node.key,
        title: named(
          workflowGroup?.workflow.workflowName,
          childShell?.title,
          there?.title,
          remote?.title,
          subagent?.title,
          subagent?.prompt.trim() ? promptTitle(subagent.prompt) : null,
        ),
        depth,
        thread: remote
          ? { environmentId: remote.environmentId, threadId: remote.threadId }
          : here(node.childThreadId),
        remote,
        agentStatus: node.status,
        request: childShell === null ? null : subagentRequest(childShell),
        startedAt: iso(node.startedAt),
        updatedAt: iso(node.updatedAt),
      },
      now,
    );
    if (workflowGroup === null) return [row];
    const members = [
      ...workflowGroup.phases.flatMap((phase) => phase.members),
      ...workflowGroup.unphasedMembers,
    ];
    return [
      row,
      ...members.flatMap((member) => [
        agentRow(
          {
            id: `member:${member.id}`,
            title: named(member.title),
            depth: depth + 1,
            thread: here(member.childThreadId),
            remote: null,
            agentStatus: member.status,
            request: null,
            startedAt: member.startedAt,
            updatedAt: member.updatedAt,
          },
          now,
        ),
        ...(tree.workflowMemberDescendants.get(member.childThreadId as ThreadId) ?? []).flatMap(
          (under) => toRows(under, depth + 1 + under.depth),
        ),
      ]),
    ];
  };
  const groups: WorkRow[][] = [];
  for (const node of tree.rows) {
    const rows = toRows(node, node.depth);
    const group = node.depth === 0 ? undefined : groups.at(-1);
    if (group) group.push(...rows);
    else groups.push(rows);
  }
  return groups;
}

/**
 * Agents and chats: the agents as the Subagents tab's tree has them, nested and on any machine, and the
 * other live threads that name this orchestrator as their parent, which that tree leaves out. Whatever
 * needs a look comes first; an agent moves together with everything under it.
 */
export function workRows(
  tree: Tree,
  shells: ReadonlyArray<Shell>,
  orchestrator: { readonly environmentId: string; readonly threadId: string },
  now: number,
  place?: (environmentId: string, threadId: string) => ThreadPlace,
): WorkRow[] {
  // The family spans moves and legacy scratch folders. Keep offline links, but never
  // count a known out-of-workspace branch or its provider-only descendants here.
  const agents = agentGroups(tree, shells, orchestrator.environmentId, now).flatMap((group) => {
    let hiddenAt = Infinity;
    const visible = group.filter(({ thread, depth }) => {
      if (depth > hiddenAt) return false;
      hiddenAt =
        thread && place?.(thread.environmentId, thread.threadId) === "other" ? depth : Infinity;
      return hiddenAt === Infinity;
    });
    return visible.length ? [visible] : [];
  });
  const listed = new Set(
    agents.flat().flatMap((row) => (row.thread && !row.remote ? [row.thread.threadId] : [])),
  );
  const chats = shells
    .filter(
      (shell) =>
        shell.environmentId === orchestrator.environmentId &&
        shell.lineage.parentThreadId === orchestrator.threadId &&
        // A side chat shares the subagent lineage but is a chat, and the tree leaves it out.
        (shell.lineage.relationshipToParent !== "subagent" || shell.lineage.sideChat === true) &&
        !listed.has(shell.id) &&
        place?.(shell.environmentId, shell.id) !== "other" &&
        !shell.archivedAt &&
        !shell.deletedAt,
    )
    .map((shell): WorkRow[] => {
      const status = workStatus(shell);
      return [
        {
          id: `chat:${shell.id}`,
          kind: "chat",
          title: shell.title,
          status,
          word: WORK_STATUS_WORD[status],
          meta: `Chat · ${since(status, shell.runtime?.activityStartedAt, shell.updatedAt, now)}`,
          depth: 0,
          thread: { environmentId: shell.environmentId, threadId: shell.id },
          remote: null,
        },
      ];
    });
  const urgency = (group: ReadonlyArray<WorkRow>) => Math.min(...group.map((r) => ORDER[r.status]));
  return [...agents, ...chats].sort((a, b) => urgency(a) - urgency(b)).flat();
}
/**
 * Splits off the agents that are done, which otherwise bury the ones that are not. A finished agent
 * stays listed while an agent or chat under it is not finished. Chats are not agents and stay.
 */
export function foldFinishedAgents(rows: ReadonlyArray<WorkRow>) {
  const listed: WorkRow[] = [];
  const finished: WorkRow[] = [];
  // Read bottom up: the first shallower row above a listed one is the one it sits under.
  let under = 0;
  for (const row of rows.toReversed()) {
    if (row.kind === "chat" || row.status !== "finished" || row.depth < under) {
      under = row.depth;
      listed.push(row);
    } else {
      finished.push(row);
    }
  }
  return { listed: listed.reverse(), finished: finished.reverse() };
}

const ORDER: Readonly<Record<WorkStatus, number>> = {
  stuck: 0,
  running: 1,
  waiting: 2,
  finished: 3,
};

export interface PullRequestRow {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly repository: string;
  readonly url: string;
  readonly state: "open" | "closed" | "merged";
  readonly checks: "passing" | "failing" | "pending" | null;
  readonly draft: boolean;
}

/** The pull requests of the agents and chats an orchestrator started, once each, open ones first. */
export function pullRequestRows(
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "pullRequests" | "environmentId" | "lineage">>,
  orchestrator: { readonly environmentId: string; readonly threadId: string },
): PullRequestRow[] {
  const seen = new Map<string, PullRequestRow>();
  for (const shell of shells) {
    if (
      shell.environmentId !== orchestrator.environmentId ||
      shell.lineage.parentThreadId !== orchestrator.threadId
    )
      continue;
    for (const pr of shell.pullRequests ?? []) {
      const key = `${pr.host}/${pr.repository}#${pr.number}`;
      seen.set(key, {
        id: key,
        number: pr.number,
        title: pr.snapshot?.title ?? `Pull request #${pr.number}`,
        repository: pr.repository,
        url: pr.url,
        state: pr.snapshot?.state ?? "open",
        checks: pr.snapshot?.checksState ?? null,
        draft: pr.snapshot?.isDraft ?? false,
      });
    }
  }
  const rank = (row: PullRequestRow) => (row.state === "open" ? 0 : row.state === "merged" ? 1 : 2);
  return [...seen.values()].sort((a, b) => rank(a) - rank(b) || b.number - a.number);
}

export interface ProjectOrchestratorRow {
  readonly id: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: "working" | "quiet";
  readonly agents: number;
  /** When the project orchestrator last reported, from its newest open item; null before the first. */
  readonly lastReportAt: string | null;
}

/** A project orchestrator is working while it or an agent under it runs. */
export function projectOrchestratorRow(
  shell: Shell,
  projectId: string,
  all: ReadonlyArray<Shell>,
  lastReportAt: string | null,
  place: (environmentId: string, threadId: string) => ThreadPlace,
): ProjectOrchestratorRow {
  const under = all.filter(
    (other) =>
      other.environmentId === shell.environmentId &&
      other.lineage.parentThreadId === shell.id &&
      !other.archivedAt &&
      !other.deletedAt &&
      workStatus(other) !== "finished" &&
      place(other.environmentId, other.id) !== "other",
  );
  const own = workStatus(shell);
  return {
    id: `${shell.environmentId}:${shell.id}`,
    environmentId: shell.environmentId,
    threadId: shell.id,
    projectId,
    title: shell.title,
    status:
      own === "running" || under.some((u) => workStatus(u) === "running") ? "working" : "quiet",
    agents: under.length,
    lastReportAt,
  };
}

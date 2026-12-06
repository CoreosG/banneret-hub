// Banneret Hub: the Work tab's agents and chats, project orchestrators and pull requests, read from the
// thread shells this machine already has. Pure, so the rows and their words are tested without a screen.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export type WorkStatus = "running" | "stuck" | "waiting" | "finished";
export const WORK_STATUS_WORD: Readonly<Record<WorkStatus, string>> = {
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
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly kind: "agent" | "chat";
  readonly status: WorkStatus;
  readonly meta: string;
}

/** The live threads that name this orchestrator as their parent: the agents and chats it started. */
export function workRows(
  shells: ReadonlyArray<Shell>,
  orchestrator: { readonly environmentId: string; readonly threadId: string },
  now: number,
): WorkRow[] {
  return shells
    .filter(
      (shell) =>
        shell.environmentId === orchestrator.environmentId &&
        shell.lineage.parentThreadId === orchestrator.threadId &&
        !shell.archivedAt &&
        !shell.deletedAt,
    )
    .map((shell): WorkRow => {
      const status = workStatus(shell);
      const kind = shell.lineage.relationshipToParent === "subagent" ? "agent" : "chat";
      const since =
        status === "running"
          ? `running since ${ago(shell.runtime?.activityStartedAt, now)}`
          : ago(shell.updatedAt, now);
      return {
        id: `${shell.environmentId}:${shell.id}`,
        environmentId: shell.environmentId,
        threadId: shell.id,
        title: shell.title,
        kind,
        status,
        meta: `${kind === "agent" ? "Agent" : "Chat"} · ${since}`,
      };
    })
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]);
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
): ProjectOrchestratorRow {
  const under = all.filter(
    (other) =>
      other.environmentId === shell.environmentId &&
      other.lineage.parentThreadId === shell.id &&
      !other.archivedAt &&
      !other.deletedAt &&
      workStatus(other) !== "finished",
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

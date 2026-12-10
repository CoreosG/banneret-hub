import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  activeAgentThread,
  threadIssueKeysEqual,
  type BanneretActiveThread,
  type BanneretBoardTask,
  type BanneretFeedToday,
  type BanneretLinkedAgentActivity,
  type BanneretTaskActivity,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { workingNow } from "./today.logic";

export interface ActiveAgent extends BanneretActiveThread {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface AgentActivity {
  readonly agents: ReadonlyArray<ActiveAgent>;
  readonly knownHosts: ReadonlySet<string>;
}

type RelayWorkingItem = BanneretFeedToday["working"]["items"][number];
export type WorkingRowItem = Omit<RelayWorkingItem, "person"> & {
  readonly person?: RelayWorkingItem["person"];
  readonly threadTitle?: string;
};

/** What the workspace filter reads from a thread. */
export interface ScopeThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly source: { readonly scratchWorkspaceId?: string | null | undefined };
}

/** An active thread on a connected environment. */
export interface DirectAgent extends ActiveAgent, ScopeThread {
  /** The thread on another environment that delegated this one. */
  readonly delegator?: ScopeThread;
}

/** The sidebar shows the thread as working because its task runs on another machine. */
export const worksRemotely = (
  thread: Pick<EnvironmentThreadShell, "remoteWorking" | "archivedAt">,
) => thread.remoteWorking === true && thread.archivedAt === null;

const shellKey = (thread: { readonly environmentId: string; readonly threadId: string }) =>
  `${thread.environmentId}:${thread.threadId}`;

const scopeThread = ({ environmentId, id, projectId, source }: EnvironmentThreadShell) => ({
  environmentId,
  id,
  projectId,
  source: { scratchWorkspaceId: source.scratchWorkspaceId },
});

/**
 * Active threads on connected environments: a thread with a live run, or one the sidebar shows as
 * working because its task runs elsewhere, which takes that task's state and time. The shell's sync
 * status does not matter, since the sidebar shows these rows while it resynchronizes.
 */
export function directActiveAgents(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
): ReadonlyArray<DirectAgent> {
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const byKey = new Map<string, EnvironmentThreadShell>();
  const tasksElsewhere = new Map<string, BanneretActiveThread[]>();
  for (const thread of threads) {
    byKey.set(shellKey({ environmentId: thread.environmentId, threadId: thread.id }), thread);
    const parent = thread.source.delegatedFrom;
    if (
      parent &&
      parent.environmentId !== thread.environmentId &&
      thread.connectionPhase === "connected"
    ) {
      const task = activeAgentThread(thread.source);
      if (task === null) continue;
      const key = shellKey(parent);
      tasksElsewhere.set(key, [...(tasksElsewhere.get(key) ?? []), task]);
    }
  }
  const remoteState = (thread: EnvironmentThreadShell) => {
    const tasks =
      tasksElsewhere.get(shellKey({ environmentId: thread.environmentId, threadId: thread.id })) ??
      [];
    const state =
      thread.pendingSubagentRequest != null || tasks.some((task) => task.state === "waiting")
        ? ("waiting" as const)
        : ("working" as const);
    const since = tasks
      .flatMap((task) => (task.state === state && task.since ? [task.since] : []))
      .toSorted()[0];
    return { state, ...(since && { since }) };
  };
  return threads.flatMap((thread) => {
    if (thread.connectionPhase !== "connected") return [];
    const { environmentId, id } = thread;
    const active =
      activeAgentThread(thread.source) ??
      (worksRemotely(thread)
        ? {
            threadId: id,
            title: thread.title,
            issues: thread.source.issues ?? [],
            ...remoteState(thread),
          }
        : null);
    if (active === null) return [];
    const from = thread.source.delegatedFrom;
    const delegator = from ? byKey.get(shellKey(from)) : undefined;
    return [
      {
        ...active,
        ...scopeThread(thread),
        label: labels.get(environmentId) ?? "",
        ...(delegator && { delegator: scopeThread(delegator) }),
      },
    ];
  });
}

/** A directly observed thread takes precedence over a copy from another host or the relay. */
export function uniqueActiveAgents(agents: ReadonlyArray<ActiveAgent>): ActiveAgent[] {
  const byThread = new Map<string, ActiveAgent>();
  for (const agent of agents) {
    if (!byThread.has(agent.threadId)) byThread.set(agent.threadId, agent);
  }
  return [...byThread.values()];
}

export function collectAgentActivity(input: {
  readonly localAgents: ReadonlyArray<ActiveAgent>;
  readonly directHosts: ReadonlyArray<EnvironmentId>;
  /** Their threads come from their own shells, so a peer's copy of one is left out. */
  readonly connectedHosts: ReadonlySet<EnvironmentId>;
  readonly peerReports: BanneretLinkedAgentActivity;
  readonly peerReportsAreCurrent: boolean;
}): AgentActivity {
  const peers = input.peerReportsAreCurrent ? input.peerReports : [];
  return {
    agents: uniqueActiveAgents([
      ...input.localAgents,
      ...peers.flatMap(({ environmentId, label, threads }) =>
        input.connectedHosts.has(environmentId)
          ? []
          : threads.map((thread) => ({ ...thread, environmentId, label })),
      ),
    ]),
    knownHosts: new Set([
      ...input.directHosts,
      ...input.peerReports.map(({ environmentId }) => environmentId),
    ]),
  };
}

function linkedTasks(agent: ActiveAgent, tasks: ReadonlyArray<BanneretBoardTask>) {
  if (agent.issues.length === 0) return [];
  return tasks.filter(({ ref }) =>
    agent.issues.some(
      (issue) =>
        ref.tracker.replaceAll("_", "-") === issue.tracker &&
        threadIssueKeysEqual({ ...ref, tracker: issue.tracker }, issue),
    ),
  );
}

const activeHostsByThread = (activity: AgentActivity) =>
  new Map<string, string>(
    activity.agents.map(({ threadId, environmentId }) => [threadId, environmentId]),
  );

export function workingAgentRows(
  activity: AgentActivity,
  relayItems: ReadonlyArray<RelayWorkingItem>,
  tasks: ReadonlyArray<BanneretBoardTask>,
): ReadonlyArray<WorkingRowItem> {
  const activeHosts = activeHostsByThread(activity);
  const relay = workingNow(relayItems).filter(
    ({ deepLink }) =>
      !deepLink ||
      !activity.knownHosts.has(deepLink.environmentId) ||
      (deepLink.threadId !== undefined &&
        activeHosts.get(deepLink.threadId) === deepLink.environmentId),
  );
  const relayByThread = new Map<string, RelayWorkingItem>();
  for (const item of relay) {
    const threadId = item.deepLink?.threadId;
    if (threadId && !relayByThread.has(threadId)) relayByThread.set(threadId, item);
  }
  const rows = activity.agents.map((agent): WorkingRowItem => {
    const task = relayByThread.get(agent.threadId)?.task ?? linkedTasks(agent, tasks)[0];
    relayByThread.delete(agent.threadId);
    return {
      ...(task && { task }),
      threadTitle: agent.title,
      sessions: 1,
      state: agent.state,
      ...(agent.since && { since: agent.since }),
      deepLink: {
        environmentId: agent.environmentId,
        threadId: agent.threadId,
        ...(agent.label && { machineLabel: agent.label }),
      },
    };
  });
  return [
    ...rows,
    ...relay.filter((item) => {
      const threadId = item.deepLink?.threadId;
      return !threadId || relayByThread.get(threadId) === item;
    }),
  ];
}

export function agentWorkOnTasks(
  activity: AgentActivity,
  tasks: ReadonlyArray<BanneretBoardTask>,
  relay: ReadonlyArray<BanneretTaskActivity>,
) {
  const activeHosts = activeHostsByThread(activity);
  const currentTaskIds = new Set<string>();
  for (const agent of activity.agents) {
    for (const task of linkedTasks(agent, tasks)) currentTaskIds.add(task.id);
  }
  const shown = new Set(tasks.map(({ id }) => id));
  const relayOnly = new Set<string>();
  for (const row of relay) {
    if (!shown.has(row.taskId)) continue;
    const activeHost = row.threadId === undefined ? undefined : activeHosts.get(row.threadId);
    if (
      activeHost !== undefined &&
      (row.environmentId === undefined || activeHost === row.environmentId)
    ) {
      currentTaskIds.add(row.taskId);
    } else if (row.environmentId === undefined || !activity.knownHosts.has(row.environmentId)) {
      relayOnly.add(row.taskId);
    }
  }
  for (const id of currentTaskIds) relayOnly.delete(id);
  return {
    atWork: new Set([...currentTaskIds, ...relayOnly]),
    count: activity.agents.length + relayOnly.size,
  };
}

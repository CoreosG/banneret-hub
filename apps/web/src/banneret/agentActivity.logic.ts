import {
  threadIssueKeysEqual,
  type BanneretActiveThread,
  type BanneretBoardTask,
  type BanneretFeedToday,
  type EnvironmentId,
} from "@t3tools/contracts";
import { workingNow } from "./today.logic";

export interface ActiveAgent extends BanneretActiveThread {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface AgentActivity {
  readonly agents: ReadonlyArray<ActiveAgent>;
  readonly liveHosts: ReadonlySet<string>;
}

type RelayWorkingItem = BanneretFeedToday["working"]["items"][number];
export type WorkingRowItem = Omit<RelayWorkingItem, "person"> & {
  readonly person?: RelayWorkingItem["person"];
  readonly threadTitle?: string;
};

/** A directly observed thread takes precedence over a copy from another host or the relay. */
export function uniqueActiveAgents(agents: ReadonlyArray<ActiveAgent>): ActiveAgent[] {
  const byThread = new Map<string, ActiveAgent>();
  for (const agent of agents) {
    if (!byThread.has(agent.threadId)) byThread.set(agent.threadId, agent);
  }
  return [...byThread.values()];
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

function currentRelayActivity(activity: AgentActivity, items: ReadonlyArray<RelayWorkingItem>) {
  const active = new Set<string>(activity.agents.map(({ threadId }) => threadId));
  return workingNow(items).filter(
    ({ state, deepLink }) =>
      state !== "working" ||
      !deepLink?.threadId ||
      !activity.liveHosts.has(deepLink.environmentId) ||
      active.has(deepLink.threadId),
  );
}

export function workingAgentRows(
  activity: AgentActivity,
  relayItems: ReadonlyArray<RelayWorkingItem>,
  tasks: ReadonlyArray<BanneretBoardTask>,
): ReadonlyArray<WorkingRowItem> {
  const relay = currentRelayActivity(activity, relayItems);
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
  relayTaskIds: ReadonlyArray<string>,
  relayItems: ReadonlyArray<RelayWorkingItem>,
) {
  const currentRelay = currentRelayActivity(activity, relayItems);
  const tasksByThread = new Map(
    currentRelay.flatMap(({ task, deepLink }) =>
      task?.id && deepLink?.threadId ? [[deepLink.threadId, task.id] as const] : [],
    ),
  );
  const currentTaskIds = new Set<string>();
  for (const agent of activity.agents) {
    for (const task of linkedTasks(agent, tasks)) currentTaskIds.add(task.id);
    const relayTask = tasksByThread.get(agent.threadId);
    if (relayTask) currentTaskIds.add(relayTask);
  }
  const shown = new Set(tasks.map(({ id }) => id));
  const remaining = new Set(currentRelay.map(({ task }) => task?.id));
  const stale = new Set(
    workingNow(relayItems)
      .filter((item) => item.state === "working")
      .map(({ task }) => task?.id),
  );
  const relayOnly = new Set(
    relayTaskIds.filter(
      (id) => shown.has(id) && !currentTaskIds.has(id) && (!stale.has(id) || remaining.has(id)),
    ),
  );
  return {
    atWork: new Set([...currentTaskIds, ...relayOnly]),
    count: activity.agents.length + relayOnly.size,
  };
}

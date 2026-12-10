import {
  EnvironmentId,
  IssueTrackerKind,
  ThreadId,
  type BanneretBoardTask,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  agentWorkOnTasks,
  collectAgentActivity,
  uniqueActiveAgents,
  workingAgentRows,
  type ActiveAgent,
} from "./agentActivity.logic";

const task = (id: string, key: string): BanneretBoardTask => ({
  id,
  title: id,
  ref: {
    tracker: "test-tracker",
    host: "tracker.example.test",
    scope: "Repo",
    key,
    url: `https://tracker.example.test/repo/${key}`,
  },
  openedAt: "",
  closedAt: null,
});
const first = task("first", "1");
const extra = task("extra", "2");
const local: ActiveAgent = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("orchestrator"),
  title: "Plan the release",
  label: "Local",
  state: "working",
  issues: [],
};
const remote: ActiveAgent = {
  environmentId: EnvironmentId.make("remote"),
  threadId: ThreadId.make("builder"),
  title: "Build the release",
  label: "Build host",
  state: "working",
  issues: [
    {
      tracker: IssueTrackerKind.make("test-tracker"),
      host: "tracker.example.test",
      scope: "repo",
      key: "1",
    },
  ],
};

it("shows one row per live thread across hosts and keeps other relay sessions", () => {
  const agents = uniqueActiveAgents([
    local,
    remote,
    { ...local, environmentId: remote.environmentId },
  ]);
  const rows = workingAgentRows(
    { agents, knownHosts: new Set(["local", "remote"]) },
    [
      { person: { login: "relay" }, state: "working", deepLink: remote },
      {
        person: { login: "relay" },
        state: "working",
        deepLink: { environmentId: "local", threadId: "ended" },
      },
      {
        person: { login: "relay" },
        state: "waiting",
        deepLink: { environmentId: "third", threadId: "third-thread" },
      },
      { person: { login: "relay" }, state: "stopped" },
    ],
    [first],
  );
  expect(rows.map((row) => row.deepLink?.threadId)).toEqual([
    "orchestrator",
    "builder",
    "third-thread",
  ]);
  expect(rows[0]?.threadTitle).toBe("Plan the release");
  expect(rows[1]?.task?.id).toBe("first");
  expect(rows[2]?.state).toBe("waiting");
});

it("counts live agents with or without tasks and supplements them with relay-only task activity", () => {
  const another = { ...remote, threadId: ThreadId.make("reviewer") };
  expect(
    agentWorkOnTasks(
      { agents: [local, remote, another], knownHosts: new Set() },
      [first, extra, first],
      ["first", "extra", "extra", "hidden"].map((taskId) => ({ taskId })),
    ),
  ).toEqual({
    count: 4,
    atWork: new Set(["first", "extra"]),
  });
  expect(
    agentWorkOnTasks({ agents: [local, remote], knownHosts: new Set() }, [first], []).count,
  ).toBe(2);
});

it("clears ended and disconnected host activity without reviving stale relay records", () => {
  const third = { environmentId: "third", threadId: "third-thread" };
  const relayToday = [
    { person: { login: "relay" }, state: "waiting", deepLink: remote, task: first },
    { person: { login: "relay" }, state: "working", deepLink: local },
    { person: { login: "relay" }, state: "working", deepLink: third, task: extra },
  ] as const;
  const relayTasks = [
    { taskId: first.id, ...remote },
    { taskId: first.id, ...local },
    { taskId: extra.id, ...third },
  ];
  const peer = { environmentId: remote.environmentId, label: remote.label, threads: [remote] };
  const connected = {
    localAgents: [local],
    directHosts: [local.environmentId],
    liveDirectHosts: new Set([local.environmentId]),
    peerReports: [peer],
    peerReportsAreCurrent: true,
  };
  const tasks = [first, extra];
  const expectOnlyRelay = (activity: ReturnType<typeof collectAgentActivity>) => {
    expect(
      workingAgentRows(activity, relayToday, tasks).map((row) => row.deepLink?.threadId),
    ).toEqual([third.threadId]);
    expect(agentWorkOnTasks(activity, tasks, relayTasks)).toEqual({
      count: 1,
      atWork: new Set([extra.id]),
    });
  };
  const online = collectAgentActivity(connected);
  expect(workingAgentRows(online, relayToday, tasks).map((row) => row.state)).toEqual([
    "working",
    "working",
    "working",
  ]);
  expect(agentWorkOnTasks(online, tasks, relayTasks)).toEqual({
    count: 3,
    atWork: new Set([first.id, extra.id]),
  });
  expectOnlyRelay(
    collectAgentActivity({
      ...connected,
      localAgents: [],
      peerReports: [{ ...peer, threads: [] }],
    }),
  );
  expectOnlyRelay(
    collectAgentActivity({
      ...connected,
      localAgents: [],
      liveDirectHosts: new Set(),
      peerReportsAreCurrent: false,
    }),
  );
});

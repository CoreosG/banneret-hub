import { AsyncResult } from "effect/reactivity";
import {
  PrimaryConnectionTarget,
  type EnvironmentConnectionPhase,
} from "@t3tools/client-runtime/connection";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type BanneretBoardTask,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import {
  agentWorkOnTasks,
  collectAgentActivity,
  directActiveAgents,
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
    connectedHosts: new Set([local.environmentId]),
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
      connectedHosts: new Set(),
      peerReportsAreCurrent: false,
    }),
  );
});

it("reads a connected host's threads only from its own shells, even before they are live", () => {
  const peer = { environmentId: remote.environmentId, label: remote.label, threads: [remote] };
  const threads = (connectedHosts: ReadonlySet<EnvironmentId>) =>
    collectAgentActivity({
      localAgents: [local],
      directHosts: [local.environmentId, remote.environmentId],
      connectedHosts,
      peerReports: [peer],
      peerReportsAreCurrent: true,
    }).agents.map((agent) => agent.threadId);

  // Connected and still resynchronizing: the peer's copy skips the workspace filter, so it stays out.
  expect(threads(new Set([local.environmentId, remote.environmentId]))).toEqual([local.threadId]);
  expect(threads(new Set([local.environmentId]))).toEqual([local.threadId, remote.threadId]);
});

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const providerInstanceId = ProviderInstanceId.make("provider");
const shell = (
  id: string,
  changes: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("project"),
  title: id,
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "model" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  ...changes,
});
const running = {
  latestRunId: RunId.make("run"),
  activeRunId: RunId.make("run"),
  status: "running",
  activityRunStatus: "running",
} as const;
const finished = { latestRunId: RunId.make("run"), status: "completed" } as const;

it("lists every thread the sidebar shows as working, here and on a linked environment", () => {
  const here = EnvironmentId.make("local");
  const there = EnvironmentId.make("linked");
  const environments = [
    { environmentId: here, label: "This machine" },
    { environmentId: there, label: "Build host" },
  ];
  const phase = Atom.family((_: EnvironmentId) =>
    Atom.make<EnvironmentConnectionPhase>("connected"),
  );
  const snapshot = Atom.family((_: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(null),
  );
  const shells = createEnvironmentThreadShellAtoms({
    shellStateAtom: () => Atom.make({ status: "live" as const, removedAt: new Map() }),
    threadFamilyAtom: () => Atom.make(AsyncResult.initial()),
    threadGroupsEnabledAtom: () => Atom.make(false),
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map(
        environments.map(({ environmentId, label }) => [
          environmentId,
          {
            target: new PrimaryConnectionTarget({
              environmentId,
              label,
              httpBaseUrl: "https://example.test",
              wsBaseUrl: "wss://example.test",
            }),
            profile: Option.none(),
            enabled: true,
          },
        ]),
      ),
    }),
    connectionPhaseAtom: phase,
    snapshotAtom: snapshot,
    hiddenThreadTagsAtom: () => Atom.make(null),
  });
  const registry = AtomRegistry.make();
  const show = (environmentId: EnvironmentId, threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
    registry.set(snapshot(environmentId), { threads } as unknown as OrchestrationV2ShellSnapshot);
  const today = () =>
    directActiveAgents(registry.get(shells.threadShellsAtom), environments).map(
      (agent) => `${agent.label}: ${agent.threadId}`,
    );
  const states = () =>
    directActiveAgents(registry.get(shells.threadShellsAtom), environments).map(
      (agent) => `${agent.threadId}: ${agent.state}`,
    );
  const times = () =>
    directActiveAgents(registry.get(shells.threadShellsAtom), environments).map(
      (agent) => `${agent.threadId}: ${agent.since ?? "no time"}`,
    );
  const sidebar = () =>
    registry
      .get(shells.threadShellsAtom)
      .filter((thread) => resolveThreadStatusPill({ thread })?.pulse === true)
      .map((thread) => thread.id);
  const task = shell("builder", {
    ...running,
    delegatedFrom: { environmentId: here, threadId: ThreadId.make("orchestrator") },
  } as Partial<OrchestrationV2ThreadShell>);

  show(here, [shell("orchestrator", running), shell("ordinary", running), shell("idle", finished)]);
  show(there, [task]);
  expect(today()).toEqual([
    "This machine: orchestrator",
    "This machine: ordinary",
    "Build host: builder",
  ]);

  // The orchestrator's own run ends while its task still runs on the other machine.
  show(here, [shell("orchestrator", finished), shell("ordinary", finished)]);
  expect(sidebar()).toEqual(["orchestrator", "builder"]);
  expect(today()).toEqual(["This machine: orchestrator", "Build host: builder"]);

  // The task asks a question or for approval, so the thread waiting on it is not working either.
  const started = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
  const asked = DateTime.makeUnsafe("2026-12-01T10:20:00.000Z");
  const startedTask = { ...task, activityRunStartedAt: started };
  show(there, [
    {
      ...startedTask,
      pendingRuntimeRequest: { kind: "user_input", createdAt: asked },
    } as unknown as OrchestrationV2ThreadShell,
  ]);
  expect(states()).toEqual(["orchestrator: waiting", "builder: waiting"]);
  // Both have waited since the question, not since the run began.
  expect(times()).toEqual([
    "orchestrator: 2026-12-01T10:20:00.000Z",
    "builder: 2026-12-01T10:20:00.000Z",
  ]);
  show(there, [startedTask]);
  expect(states()).toEqual(["orchestrator: working", "builder: working"]);
  expect(times()).toEqual([
    "orchestrator: 2026-12-01T10:00:00.000Z",
    "builder: 2026-12-01T10:00:00.000Z",
  ]);
  // A wait with no request has no known start, so no time is made up.
  show(there, [{ ...startedTask, activityRunStatus: "waiting" }]);
  expect(times()).toEqual(["orchestrator: no time", "builder: no time"]);

  show(there, [shell("builder", finished)]);
  expect(today()).toEqual([]);

  show(there, [task]);
  registry.set(phase(there), "reconnecting");
  expect(today()).toEqual([]);
  registry.dispose();
});

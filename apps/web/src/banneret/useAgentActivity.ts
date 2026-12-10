import { useAtomValue } from "@effect/atom-react";
import { subscribeDynamicWithSession, type RpcSession } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentSubscriptionAtomFamily,
  environmentConnectionAtom,
} from "@t3tools/client-runtime/state/runtime";
import { BANNERET_RELAY_FEED_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentIdentities } from "../state/environments";
import { environmentSummaries } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import {
  collectAgentActivity,
  directActiveAgents,
  type AgentActivity,
  type DirectAgent,
} from "./agentActivity.logic";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { useOrchestrators } from "./orchestratorStore";
import { useWorkspaceScopedThreads } from "./useWorkspaceScopedThreads";

const linkedActivity = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:linked-agent-activity",
  subscribe: () =>
    subscribeDynamicWithSession(BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity, () =>
      Effect.succeed({}),
    ),
});

const disconnected = Atom.make<RpcSession | null>(null);
const connectedSession = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(environmentConnectionAtom(connectionAtomRuntime, environmentId), (result) => {
    const connection = AsyncResult.getOrElse(result, () => null);
    return connection?.[0].phase === "connected" ? Option.getOrNull(connection[1]) : null;
  }),
);

const localActivity = Atom.make((get) =>
  directActiveAgents(
    get(environmentThreadShells.threadShellsAtom),
    get(environmentSummaries.identitiesAtom),
  ),
).pipe(Atom.withEquality((before, after) => JSON.stringify(before) === JSON.stringify(after)));
const noLocalActivity = Atom.make<ReadonlyArray<DirectAgent>>([]);

const emptyActivity: AgentActivity = { agents: [], knownHosts: new Set() };

const threadOf = (agent: { environmentId: EnvironmentId; threadId: string }) =>
  `${agent.environmentId}:${agent.threadId}`;

/** Agents at work in the active workspace, whose relay is `target`. */
export function useAgentActivity(target: RelayTarget | null): AgentActivity {
  const environmentId = target?.environmentId ?? null;
  const agents = useAtomValue(target === null ? noLocalActivity : localActivity);
  const inWorkspace = new Set(useWorkspaceScopedThreads(agents));
  // The sidebar shows the main orchestrator in its own row, whatever project it is in.
  const main = useOrchestrators((state) =>
    target === null ? undefined : state.byRelay[relayKey(target)]?.main,
  );
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const environments = useEnvironmentIdentities();
  const session = useAtomValue(
    environmentId === null ? disconnected : connectedSession(environmentId),
  );
  const linked = useEnvironmentQuery(
    environmentId === null ? null : linkedActivity({ environmentId, input: {} }),
  );
  if (environmentId === null) return emptyActivity;
  const activity = collectAgentActivity({
    localAgents: agents,
    directHosts: environments.map(({ environmentId }) => environmentId),
    liveDirectHosts: live,
    peerReports: linked.data?.[1] ?? [],
    peerReportsAreCurrent: session !== null && linked.isSuccess && session === linked.data?.[0],
  });
  // Filtered after the merge, so a peer's copy cannot bring back another workspace's thread.
  const elsewhere = new Set(
    agents
      .filter(
        (agent) =>
          !inWorkspace.has(agent) &&
          !(agent.environmentId === environmentId && agent.threadId === main),
      )
      .map(threadOf),
  );
  return {
    ...activity,
    agents: activity.agents.filter((agent) => !elsewhere.has(threadOf(agent))),
  };
}

import { useAtomValue } from "@effect/atom-react";
import { subscribeDynamicWithSession, type RpcSession } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentSubscriptionAtomFamily,
  environmentConnectionAtom,
} from "@t3tools/client-runtime/state/runtime";
import {
  activeAgentThread,
  BANNERET_RELAY_FEED_WS_METHODS,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentIdentities } from "../state/environments";
import { environmentSummaries } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { collectAgentActivity, type ActiveAgent, type AgentActivity } from "./agentActivity.logic";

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

const localActivity = Atom.make((get): ReadonlyArray<ActiveAgent> =>
  get(environmentSummaries.identitiesAtom).flatMap(({ environmentId, label }) => {
    if (!get(liveShellEnvironmentIdsAtom).has(environmentId)) return [];
    return get(environmentThreadShells.environmentThreadsAtom(environmentId)).flatMap((thread) => {
      const active = activeAgentThread(thread);
      return active === null ? [] : [{ ...active, environmentId, label }];
    });
  }),
).pipe(Atom.withEquality((before, after) => JSON.stringify(before) === JSON.stringify(after)));
const noLocalActivity = Atom.make<ReadonlyArray<ActiveAgent>>([]);

const emptyActivity: AgentActivity = { agents: [], knownHosts: new Set() };

export function useAgentActivity(environmentId: EnvironmentId | null): AgentActivity {
  const agents = useAtomValue(environmentId === null ? noLocalActivity : localActivity);
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const environments = useEnvironmentIdentities();
  const session = useAtomValue(
    environmentId === null ? disconnected : connectedSession(environmentId),
  );
  const linked = useEnvironmentQuery(
    environmentId === null ? null : linkedActivity({ environmentId, input: {} }),
  );
  if (environmentId === null) return emptyActivity;
  return collectAgentActivity({
    localAgents: agents,
    directHosts: environments.map(({ environmentId }) => environmentId),
    liveDirectHosts: live,
    peerReports: linked.data?.[1] ?? [],
    peerReportsAreCurrent: session !== null && linked.isSuccess && session === linked.data?.[0],
  });
}

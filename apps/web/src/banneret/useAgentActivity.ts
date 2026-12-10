import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  activeAgentThread,
  BANNERET_RELAY_FEED_WS_METHODS,
  type EnvironmentId,
} from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { useQuietThreadShells } from "../state/entities";
import { useEnvironmentIdentities } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { uniqueActiveAgents, type AgentActivity } from "./agentActivity.logic";

const linkedActivity = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  tag: BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity,
  label: "environment-data:linked-agent-activity",
});

const emptyActivity: AgentActivity = { agents: [], liveHosts: new Set() };

export function useAgentActivity(environmentId: EnvironmentId | null): AgentActivity {
  const shells = useQuietThreadShells();
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const environments = useEnvironmentIdentities();
  const linked = useEnvironmentQuery(
    environmentId === null ? null : linkedActivity({ environmentId, input: {} }),
  );
  if (environmentId === null) return emptyActivity;
  const peers = live.has(environmentId) ? (linked.data ?? []) : [];
  const local = shells.flatMap((shell) => {
    if (!live.has(shell.environmentId)) return [];
    const active = activeAgentThread(shell.source);
    const label = environments.find((entry) => entry.environmentId === shell.environmentId)?.label;
    return active === null
      ? []
      : [{ ...active, environmentId: shell.environmentId, label: label ?? "" }];
  });
  return {
    agents: uniqueActiveAgents([
      ...local,
      ...peers.flatMap((peer) =>
        live.has(peer.environmentId)
          ? []
          : peer.threads.map((thread) => ({
              ...thread,
              environmentId: peer.environmentId,
              label: peer.label,
            })),
      ),
    ]),
    liveHosts: new Set([
      ...live,
      ...peers.flatMap((peer) => (peer.owner ? [peer.environmentId] : [])),
    ]),
  };
}

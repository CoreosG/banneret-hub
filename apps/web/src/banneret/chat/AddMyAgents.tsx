import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import type { RelayTarget } from "../enrolmentStore";
import { countLabel } from "../countLabel";
import { chatRpc } from "./client";

/**
 * One add call per agent, as the relay has no batch call. States: choosing, then adding until every call
 * has answered, then choosing again with only the refused agents still chosen and named.
 */
export function AddMyAgents({
  target,
  channelId,
  agents,
  changed,
}: {
  target: RelayTarget;
  channelId: string;
  /** The person's own agents that are not in the channel yet. */
  agents: readonly { id: string; login: string }[];
  changed: () => void;
}) {
  const [chosen, choose] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const picked = agents.filter((agent) => chosen.has(agent.id));
  const add = async () => {
    setPending(true);
    setError("");
    const refused: { id: string; why: string }[] = [];
    for (const agent of picked) {
      try {
        await chatRpc.run(target, { kind: "addMember", id: channelId, member: agent.id });
      } catch (e) {
        refused.push({
          id: agent.id,
          why: `Could not add ${agent.login}: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
    }
    choose(new Set(refused.map((r) => r.id)));
    setError(refused.map((r) => r.why).join(" "));
    setPending(false);
    changed();
  };
  if (!agents.length) return null;
  return (
    <details>
      <summary>Add my agents</summary>
      <ul>
        {agents.map((agent) => (
          <li key={agent.id}>
            <label className="flex items-center gap-2 py-1">
              <Checkbox
                checked={chosen.has(agent.id)}
                disabled={pending}
                onCheckedChange={(checked) =>
                  choose((before) => {
                    const next = new Set(before);
                    if (checked) next.add(agent.id);
                    else next.delete(agent.id);
                    return next;
                  })
                }
              />
              <span className="min-w-0 break-all">{agent.login}</span>
            </label>
          </li>
        ))}
      </ul>
      <p className="py-1 text-xs text-muted-foreground">
        Agents you add can read this channel's earlier messages.
      </p>
      <Button size="sm" disabled={!picked.length || pending} onClick={() => void add()}>
        {picked.length ? "Add " + countLabel(picked.length, "agent") : "Add agents"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

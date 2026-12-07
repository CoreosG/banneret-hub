import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { cn } from "../../lib/utils";
import type { RelayTarget } from "../enrolmentStore";
import { countLabel } from "../countLabel";
import { FilterBox } from "../ui/FilterBox";
import { chatRpc } from "./client";

/** Why the relay refused an agent, in plain words. Its own message names accounts and rules. */
function refusalReason(error: unknown) {
  const code = (error as { code?: unknown }).code;
  if (code === "agent_paused") return "Resume this agent before adding it.";
  if (code === "capacity") return "The channel is full.";
  if (code === "forbidden")
    return "This channel won't accept it. You must be a member, and the channel must allow agents.";
  return "It wasn't added. Try again.";
}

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
  agents: readonly {
    id: string;
    login: string;
    description?: string | undefined;
    paused: boolean;
  }[];
  changed: () => void;
}) {
  const [chosen, choose] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(new Map());
  const [query, setQuery] = useState("");
  const showFilter = agents.length >= 5 || query !== "";
  const matches = (login: string) => login.toLowerCase().includes(query.trim().toLowerCase());
  const shown = agents.filter((agent) => matches(agent.login));
  const picked = agents.filter((agent) => !agent.paused && chosen.has(agent.id));
  const hiddenCount = picked.filter((agent) => !matches(agent.login)).length;
  const error = picked.flatMap((agent) => refusals.get(agent.id) ?? []).join(" ");
  const add = async () => {
    if (pending || picked.length === 0) return;
    setPending(true);
    setRefusals(new Map());
    const refused = new Map<string, string>();
    for (const agent of picked) {
      try {
        await chatRpc.run(target, { kind: "addMember", id: channelId, member: agent.id });
      } catch (e) {
        refused.set(agent.id, `Could not add ${agent.login}: ${refusalReason(e)}`);
      }
    }
    choose(new Set(refused.keys()));
    setRefusals(refused);
    setPending(false);
    changed();
  };
  if (!agents.length) return null;
  return (
    <details>
      <summary>Add my agents</summary>
      {showFilter && (
        <FilterBox
          className="my-2 max-w-none"
          label="Find an agent"
          placeholder="Find an agent"
          value={query}
          onChange={setQuery}
        />
      )}
      <ul className="max-h-56 overflow-y-auto pe-1">
        {shown.map((agent) => (
          <li key={agent.id}>
            <label
              className={cn(
                "flex items-center gap-2 py-1",
                agent.paused && "text-muted-foreground",
              )}
            >
              <Checkbox
                aria-label={agent.login}
                checked={!agent.paused && chosen.has(agent.id)}
                disabled={pending || agent.paused}
                onCheckedChange={(checked) => {
                  choose((before) => {
                    const next = new Set(before);
                    if (checked) next.add(agent.id);
                    else next.delete(agent.id);
                    return next;
                  });
                  if (!checked)
                    setRefusals((before) => {
                      const next = new Map(before);
                      next.delete(agent.id);
                      return next;
                    });
                }}
              />
              <span className="grid min-w-0 flex-1">
                <span className="break-all">{agent.login}</span>
                {agent.description && (
                  <span className="truncate text-xs text-muted-foreground">
                    {agent.description}
                  </span>
                )}
              </span>
              {agent.paused && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Paused</span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="py-2 text-xs text-muted-foreground">No agents match.</p>}
      <p className="py-1 text-xs text-muted-foreground">
        Agents you add can read this channel's earlier messages.
      </p>
      <Button size="sm" disabled={!picked.length || pending} onClick={() => void add()}>
        {picked.length ? "Add " + countLabel(picked.length, "agent") : "Add agents"}
      </Button>
      {hiddenCount > 0 && (
        <span className="ms-2 text-xs text-muted-foreground" aria-live="polite">
          {hiddenCount} selected outside the filter
        </span>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

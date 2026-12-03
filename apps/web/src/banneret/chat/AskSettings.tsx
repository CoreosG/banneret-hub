import { answerModeSentence } from "./answerMode";
import type { AgentAskPolicy, AgentAskPolicyEdit, AgentAskRule } from "@t3tools/contracts";
import { useState } from "react";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { handles, useChatRead } from "./client";

export function AskSettings({
  enterprise,
  policy,
  save,
}: {
  enterprise: EnterpriseFeed;
  policy: AgentAskPolicy;
  save: (edit: AgentAskPolicyEdit) => void;
}) {
  const [scope, setScope] = useState("person");
  const people = enterprise.feed.team?.value?.people ?? [];
  const configurable = enterprise.feed.chatFlags?.includes("chat_policy");
  const sources = configurable ? people : people.filter((p) => p.admission !== "outside");
  const outsiders = new Set(people.filter((p) => p.admission === "outside").map((p) => p.login));
  const roles = [...new Map(sources.map((p) => [p.role.id, p.role])).values()];
  const agents = useChatRead(() => handles(enterprise.target), enterprise.feed.chatRevision ?? 0);
  const options =
    scope === "role"
      ? roles.map((r) => ({ id: r.id, label: r.name }))
      : scope === "agent"
        ? (agents.value ?? [])
            .filter((h) => configurable || !outsiders.has(h.owner))
            .map((h) => ({ id: h.id, label: h.login }))
        : sources.map((p) => ({ id: p.id, label: p.login }));
  return (
    <section className="grid gap-3">
      <label>
        Asks from other people's agents{" "}
        <select
          value={policy.default}
          onChange={(e) =>
            save({ kind: "default", value: e.target.value === "off" ? "off" : "approve" })
          }
        >
          <option value="approve">Ask me each time</option>
          <option value="off">Off</option>
        </select>
      </label>
      <form
        key={[policy.maxTokens, policy.maxSeconds, policy.usageWindowBelowPercent].join(":")}
        className="grid gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const usage = data.get("usage");
          const maxTokens = Number(data.get("tokens"));
          const maxSeconds = Number(data.get("seconds"));
          const usageWindowBelowPercent = usage ? Number(usage) : null;
          const limits = {
            ...(maxTokens !== policy.maxTokens && { maxTokens }),
            ...(maxSeconds !== policy.maxSeconds && { maxSeconds }),
            ...(usageWindowBelowPercent !== (policy.usageWindowBelowPercent ?? null) && {
              usageWindowBelowPercent,
            }),
          };
          if (Object.keys(limits).length) save({ kind: "limits", ...limits });
        }}
      >
        <label>
          Maximum tokens{" "}
          <input name="tokens" type="number" min={1} required defaultValue={policy.maxTokens} />
        </label>
        <label>
          Maximum seconds{" "}
          <input name="seconds" type="number" min={1} required defaultValue={policy.maxSeconds} />
        </label>
        <label>
          Auto-accept only below usage (%){" "}
          <input
            name="usage"
            type="number"
            min={0}
            max={100}
            defaultValue={policy.usageWindowBelowPercent}
          />
        </label>
        <button>Save limits</button>
      </form>
      {policy.effectiveAnswerMode?.source === "owner" && (
        <label>
          Answer permissions{" "}
          <select
            value={policy.answerMode ?? "read_only"}
            onChange={(e) =>
              save({
                kind: "limits",
                answerMode: e.target.value === "owner_policy" ? "owner_policy" : "read_only",
              })
            }
          >
            <option value="read_only">Read only</option>
            <option value="owner_policy">Use the answering thread’s permissions</option>
          </select>
        </label>
      )}
      <p>{answerModeSentence(policy.effectiveAnswerMode)}</p>
      <h3>Auto-accept rules</h3>
      <ul>
        {policy.auto.map((r) => (
          <li key={JSON.stringify(r)}>
            {"person" in r.from
              ? r.from.person.login
              : "agent" in r.from
                ? (new Map(agents.value?.map((h) => [h.id, h.login])).get(r.from.agent) ??
                  r.from.agent)
                : r.from.role.name}{" "}
            · {r.kinds.join(", ")}{" "}
            <button onClick={() => save({ kind: "rule", add: false, rule: r })}>Remove</button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const id = data.get("subject");
          const entry = options.find((o) => o.id === id);
          if (!entry) return;
          const kind = data.get("kind");
          const rule: AgentAskRule =
            scope === "agent"
              ? { from: { agent: entry.id }, kinds: ["question"] }
              : scope === "role"
                ? { from: { role: { id: entry.id, name: entry.label } }, kinds: ["question"] }
                : {
                    from: { person: { id: entry.id, login: entry.label } },
                    kinds: [kind === "review" || kind === "handoff" ? kind : "question"],
                  };
          save({ kind: "rule", add: true, rule });
        }}
      >
        <label>
          From{" "}
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="person">Person</option>
            <option value="agent">Agent</option>
            <option value="role">Role</option>
          </select>
        </label>
        <select aria-label="Rule subject" name="subject" key={scope}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <select aria-label="Auto-accept kind" name="kind" key={"kind:" + scope}>
          <option value="question">Questions</option>
          {scope === "person" && (
            <>
              <option value="review">Reviews</option>
              <option value="handoff">Hand-offs</option>
            </>
          )}
        </select>
        <button disabled={!options.length}>Add rule</button>
      </form>
      {agents.error && <p role="alert">{agents.error}</p>}
    </section>
  );
}

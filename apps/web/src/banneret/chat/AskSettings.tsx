import { answerModeSentence } from "./answerMode";
import type { AgentAskPolicy, AgentAskPolicyEdit, AgentAskRule } from "@t3tools/contracts";
import { useState } from "react";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { autoBudgets, saveDailyCap } from "./autoBudgets";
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
  const [capRevision, setCapRevision] = useState(0);
  const [capError, setCapError] = useState("");
  const budgets = useChatRead(() => autoBudgets(enterprise.target), capRevision);
  // A budget exists here; it only applies once the relay lets this machine decide (`owner_machine`).
  const hasBudget =
    budgets.value !== undefined &&
    (budgets.value.dailyCap !== undefined ||
      budgets.value.recipes.some(
        (r) =>
          r.accounts.length > 0 || r.overrides.some((o) => o.accounts.length > 0 || o.dailyCap),
      ));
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
        key={[policy.maxTokens, policy.maxSeconds].join(":")}
        className="grid gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const maxTokens = Number(data.get("tokens"));
          const maxSeconds = Number(data.get("seconds"));
          const limits = {
            ...(maxTokens !== policy.maxTokens && { maxTokens }),
            ...(maxSeconds !== policy.maxSeconds && { maxSeconds }),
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
        <button>Save limits</button>
      </form>
      {hasBudget && policy.autoDecision !== "owner_machine" && (
        <p role="status" data-limits-inactive className="max-w-prose">
          Limits not active yet. Your daily cap and account lists apply once this machine decides
          for the relay, which only the machine that holds your main orchestrator does.
        </p>
      )}
      <form
        key={"cap:" + (budgets.value?.dailyCap ?? "none")}
        className="grid gap-1"
        data-auto-daily-cap
        onSubmit={(e) => {
          e.preventDefault();
          const raw = String(new FormData(e.currentTarget).get("cap") ?? "").trim();
          saveDailyCap(enterprise.target, raw === "" ? null : Number(raw)).then(
            () => {
              setCapError("");
              setCapRevision((n) => n + 1);
            },
            (cause: unknown) =>
              setCapError(cause instanceof Error ? cause.message : "Could not save the cap."),
          );
        }}
      >
        <label>
          Auto-accept at most{" "}
          <input
            name="cap"
            type="number"
            min={1}
            max={1000}
            placeholder="no cap"
            defaultValue={budgets.value?.dailyCap}
          />{" "}
          questions a day
        </label>
        <small className="max-w-prose">
          Today, counted on {enterprise.enrolment.label ?? "this machine"}:{" "}
          {budgets.value?.today.overall ?? 0} accepted by a rule. At the cap, questions wait for
          your click.
        </small>
        <button>Save daily cap</button>
        {capError && <p role="alert">{capError}</p>}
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

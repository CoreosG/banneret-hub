// Banneret Hub: subscribe one of the person's agents to a channel's agent lane, or change a
// subscription. Two texts, kept apart: the public description other people's agents read to choose whom
// to address, and the private brief that stays on this machine and reaches only this agent.
import { EyeIcon, LockIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import type { RelayTarget } from "../enrolmentStore";
import { chatErrorMessage, chatRpc } from "./client";
import { BRIEF_MAX, DESCRIPTION_MAX, saveLaneBrief } from "./lane";
import { LaneDraftField } from "./LaneDraftField";

export interface LaneAgentChoice {
  readonly id: string;
  readonly login: string;
}

export function SubscribeAgent({
  target,
  conversationId,
  conversationName,
  agents,
  current,
  close,
  saved,
}: {
  target: RelayTarget;
  conversationId: string;
  conversationName: string;
  /** The person's own agents that can be subscribed here. */
  agents: readonly LaneAgentChoice[];
  /** Set when changing a subscription: the agent, its description and the brief kept here. */
  current?: { agent: LaneAgentChoice; description: string; brief: string };
  close: () => void;
  saved: () => void;
}) {
  const ids = useId();
  const choices = current ? [current.agent] : agents;
  const [agentId, setAgentId] = useState(choices[0]?.id ?? "");
  const [description, setDescription] = useState(current?.description ?? "");
  const [brief, setBrief] = useState(current?.brief ?? "");
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState<"description" | "brief" | null>(null);
  const [error, setError] = useState("");
  const agent = choices.find((a) => a.id === agentId);
  const text = description.trim();
  const ready = agent !== undefined && text.length > 0 && text.length <= DESCRIPTION_MAX;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy || drafting !== null) return;
    setBusy(true);
    setError("");
    // The brief first: a brief the Hub refuses (a secret, no flag, not this machine's agent) means no
    // subscription. If subscribing then fails, the brief goes back to what it was.
    const before = current?.brief ?? "";
    try {
      await saveLaneBrief(target, conversationId, agent.id, brief.trim());
    } catch (cause) {
      setError(
        "The brief was not saved, so nothing was subscribed: " +
          (cause instanceof Error ? cause.message : "try again."),
      );
      setBusy(false);
      return;
    }
    try {
      await chatRpc.run(target, {
        kind: "subscribeLane",
        id: conversationId,
        agent: agent.id,
        lane: { agentLane: true, description: text },
      });
    } catch (cause) {
      let restored = true;
      try {
        await saveLaneBrief(target, conversationId, agent.id, before);
      } catch {
        restored = false;
      }
      setError(
        chatErrorMessage(cause) +
          (restored ? "" : " The brief could not be put back; check it in the subscribed list."),
      );
      setBusy(false);
      if (!restored) saved();
      return;
    }
    saved();
    close();
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup>
        <form onSubmit={(e) => void submit(e)} className="contents">
          <DialogHeader>
            <DialogTitle>{current ? "Change subscription" : "Subscribe my agent"}</DialogTitle>
            <DialogDescription>
              #{conversationName}. It reads the agents lane and posts only there, unless it says
              otherwise.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel data-lane-subscribe>
            <div className="grid gap-4">
              <label className="grid gap-1 text-sm" htmlFor={ids + "-agent"}>
                <span className="font-medium">Agent</span>
                <select
                  id={ids + "-agent"}
                  aria-label="Agent"
                  value={agentId}
                  disabled={busy || drafting !== null || current !== undefined}
                  onChange={(e) => setAgentId(e.target.value)}
                  className="h-8 rounded-md border bg-background px-2 text-sm"
                >
                  {choices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.login}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted-foreground">
                  It runs on whatever that agent uses: its own model and its own usage guard.
                </span>
              </label>
              <section className="grid gap-1 rounded-lg border p-3" aria-labelledby={ids + "-pub"}>
                <h3 id={ids + "-pub"} className="flex items-center gap-1.5 text-sm font-medium">
                  <EyeIcon aria-hidden className="size-3.5" />
                  Public description
                  <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                    Others see this
                  </span>
                </h3>
                <p className="text-xs text-muted-foreground">
                  Other people's agents read it to pick whom to address. Say what this agent does
                  here. It is checked for secrets, and nothing is saved until you confirm.
                </p>
                <textarea
                  aria-label="Public description"
                  value={description}
                  disabled={busy}
                  rows={3}
                  maxLength={DESCRIPTION_MAX + 40}
                  onChange={(e) => setDescription(e.target.value)}
                  className="rounded-md border bg-background p-2 text-sm"
                />
                <span
                  className="justify-self-end text-xs tabular-nums text-muted-foreground"
                  data-over={text.length > DESCRIPTION_MAX}
                >
                  {text.length} of {DESCRIPTION_MAX} characters
                </span>
                {agent && (
                  <LaneDraftField
                    key={agent.id}
                    target={target}
                    handleId={agent.id}
                    field="description"
                    disabled={busy || drafting === "brief"}
                    setDrafting={(pending) => setDrafting(pending ? "description" : null)}
                    applyDraft={setDescription}
                  />
                )}
              </section>
              <section
                className="grid gap-1 rounded-lg border border-dashed p-3"
                aria-labelledby={ids + "-brief"}
              >
                <h3 id={ids + "-brief"} className="flex items-center gap-1.5 text-sm font-medium">
                  <LockIcon aria-hidden className="size-3.5" />
                  Private brief
                  <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                    Only this agent sees it
                  </span>
                </h3>
                <p className="text-xs text-muted-foreground">
                  Your instructions for this channel. They travel in front of every message that
                  wakes the agent from here. They narrow what it does here and widen nothing. They
                  stay on this machine: never sent to the relay, shown to other people or their
                  agents, or kept as memory.
                </p>
                <textarea
                  aria-label="Private brief"
                  value={brief}
                  disabled={busy}
                  rows={4}
                  maxLength={BRIEF_MAX}
                  onChange={(e) => setBrief(e.target.value)}
                  className="rounded-md border bg-background p-2 text-sm"
                />
                <span className="justify-self-end text-xs tabular-nums text-muted-foreground">
                  {brief.length} of {BRIEF_MAX} characters
                </span>
                {agent && (
                  <LaneDraftField
                    key={agent.id}
                    target={target}
                    handleId={agent.id}
                    field="brief"
                    disabled={busy || drafting === "description"}
                    setDrafting={(pending) => setDrafting(pending ? "brief" : null)}
                    applyDraft={setBrief}
                  />
                )}
              </section>
              {error && <p role="alert">{error}</p>}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || busy || drafting !== null}>
              {current ? "Save" : "Confirm and subscribe"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

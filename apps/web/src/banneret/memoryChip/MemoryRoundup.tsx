// Banneret Hub: the memory roundup. The setting turns it on (daily, or the next time the main chat opens)
// and the card shows what waits in To review, in the main orchestrator's chat only. Memory never
// interrupts: with the roundup off nothing shows, and no roundup adds to a badge or sends a notice
// (docs/hub/prd/PRD-MEM-memory-parity.md, S27). Turning it on is the person's; the server refuses others.
import type {
  EnvironmentId,
  MemoryRoundupMode,
  MemoryRoundupView,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { BellOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { useChatRead } from "../chat/client";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { showOrchestratorMemory } from "../orchestratorSurface/surface";
import { callRoundup, useVerifiedPerson } from "./client";
import { boxLabel, ROUNDUP_CHOICES, roundupModeText, waitingLine } from "./logic";

export function MemoryRoundupSetting(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const person = useVerifiedPerson(environmentId);
  const [saved, setSaved] = useState<MemoryRoundupMode>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const read = useChatRead(async () => {
    const reply = await callRoundup(environmentId, { kind: "read", opening: false });
    if (!reply.ok) throw new Error(reply.message);
    return reply.value.mode;
  }, environmentId);
  const mode = saved ?? read.value;
  async function choose(next: MemoryRoundupMode) {
    setSaving(true);
    const reply = await callRoundup(environmentId, { kind: "set", mode: next });
    if (reply.ok) {
      setSaved(reply.value.mode);
      setError(undefined);
    } else setError(reply.message);
    setSaving(false);
  }
  if (mode === undefined) return null;
  return (
    <SettingsRow
      title={`Memory roundup on ${label}`}
      description="Memory never interrupts you. A roundup lists what waits in To review, once a day or the next time you open the main chat. Nothing pings you either way."
      status={error}
      control={
        person ? (
          <select
            aria-label={`Memory roundup on ${label}`}
            value={mode}
            disabled={saving}
            onChange={(event) => void choose(event.target.value as MemoryRoundupMode)}
            className="h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50"
          >
            {ROUNDUP_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground text-sm">{roundupModeText(mode)}</span>
        )
      }
    />
  );
}

function Roundup(props: {
  readonly thread: ScopedThreadRef;
  readonly view: MemoryRoundupView;
  readonly relayOrigin: string;
}) {
  const { thread, view, relayOrigin } = props;
  const [closed, setClosed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server this roundup was shown, so a daily one does not come due again today
  useEffect(() => {
    void callRoundup(thread.environmentId, { kind: "shown" });
  }, [thread.environmentId]);
  if (closed) return null;
  return (
    <section
      aria-label="Memory roundup"
      className="chat-content-lane my-2 grid gap-2 rounded-xl border border-border bg-card p-3 text-sm"
    >
      <header className="flex items-center gap-2">
        <BellOffIcon aria-hidden className="size-4 text-muted-foreground" />
        <h3 className="font-medium">Memory roundup</h3>
      </header>
      <p className="text-muted-foreground text-xs">
        {waitingLine(view.count)}. This is quiet: nothing pinged you.
      </p>
      <ul aria-label="Waiting in To review" className="grid gap-1.5">
        {view.items.map((item) => (
          <li key={item.key} className="grid gap-0.5">
            <span>{item.text}</span>
            <span className="text-muted-foreground text-xs">
              {boxLabel(item.box)}
              {item.why ? ` · ${item.why}` : ""}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => {
            showOrchestratorMemory(thread, { relayOrigin });
            setClosed(true);
          }}
        >
          Open To review
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setClosed(true)}>
          Later
        </Button>
      </div>
    </section>
  );
}

/** The roundup in the main orchestrator's chat, when it is due. Anywhere else it renders nothing. */
export function MemoryRoundupCard({ thread }: { thread: ScopedThreadRef }) {
  const prefix = relayKey({ environmentId: thread.environmentId, relayOrigin: "" });
  const relayOrigin = useOrchestrators((state) =>
    Object.entries(state.byRelay)
      .find(
        ([key, designations]) => key.startsWith(prefix) && designations.main === thread.threadId,
      )?.[0]
      .slice(prefix.length),
  );
  const person = useVerifiedPerson(relayOrigin !== undefined ? thread.environmentId : null);
  const key = `${thread.environmentId}:${thread.threadId}`;
  const read = useChatRead(
    async () => {
      if (relayOrigin === undefined || !person) return null;
      const reply = await callRoundup(thread.environmentId, {
        kind: "read",
        threadId: thread.threadId,
        opening: true,
      });
      return { key, view: reply.ok ? reply.value : null };
    },
    JSON.stringify([key, relayOrigin, person]),
  );
  const view = read.value?.key === key ? read.value.view : null;
  if (relayOrigin === undefined || !person || !view?.due || view.items.length === 0) return null;
  return <Roundup key={key} thread={thread} view={view} relayOrigin={relayOrigin} />;
}

// Banneret Hub: the person panel's Wake button and usage percentages (PRD-UI-team R9, R13). Nothing here
// says when anything happened, so a usage window's reset time is never shown.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  TEAM_USAGE_FLAG,
  TEAM_WAKE_FLAG,
  type TeamPersonAction,
  type TeamUsageWindow,
} from "@t3tools/contracts";
import { BellIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useChatRead } from "../chat/client";
import type { RelayTarget } from "../enrolmentStore";
import { PercentBar } from "../usageGuard/UsageBar";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:company-team-person",
  tag: BANNERET_RELAY_FEED_WS_METHODS.teamPerson,
});

async function teamPerson({ environmentId, relayOrigin }: RelayTarget, action: TeamPersonAction) {
  const result = await runAtomCommand(appAtomRegistry, command, {
    environmentId,
    input: { relayOrigin, action },
  });
  if (result._tag !== "Success") throw new Error("Cannot reach this machine.");
  if (result.value.kind === "refused") throw new Error(result.value.message);
  return result.value;
}

/** How often an open panel reads the person's controls again, so usage they start sharing shows up. */
const PERSON_REREAD_MS = 15_000;

/**
 * What the viewer may do with and see of this person. Read when their panel opens, again when the window is
 * back in focus, and every 15 seconds while it stays open.
 */
export function useTeamPerson(target: RelayTarget, personId: string, flags: readonly string[]) {
  const offered = flags.includes(TEAM_WAKE_FLAG) || flags.includes(TEAM_USAGE_FLAG);
  const [tick, setTick] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- usage a person starts sharing reaches the relay with their next heartbeat, so the open panel reads again on focus and on a short timer
  useEffect(() => {
    if (!offered) return;
    const again = () => setTick((n) => n + 1);
    const timer = setInterval(again, PERSON_REREAD_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [offered]);
  const read = useChatRead(async () => {
    if (!offered) return undefined;
    const result = await teamPerson(target, { kind: "read", personId });
    return result.kind === "controls" ? { ...result, personId } : undefined;
  }, `${personId}:${offered}:${tick}`);
  // The panel is reused for the next person, whose answer may still be on the way.
  return offered && read.value?.personId === personId ? read.value : undefined;
}

/** Sends the fixed wake message to the person's main orchestrator. */
export function WakeButton(props: { target: RelayTarget; personId: string; login: string }) {
  // One key for as long as the panel shows this person, so a retry is the same message.
  const [key] = useState(randomUUID);
  const [state, setState] = useState<"ready" | "sending" | "sent">("ready");
  const [error, setError] = useState("");
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={state !== "ready"}
        aria-label={`Wake ${props.login}'s orchestrator`}
        onClick={async () => {
          setState("sending");
          setError("");
          try {
            await teamPerson(props.target, { kind: "wake", personId: props.personId, key });
            setState("sent");
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setState("ready");
          }
        }}
      >
        <BellIcon aria-hidden />
        {state === "sent" ? "Wake sent" : "Wake"}
      </Button>
      {error && (
        <p role="alert" className="w-full text-sm">
          {error}
        </p>
      )}
    </>
  );
}

// Both lists are open: a provider or window the Hub does not know shows as the relay names it.
const providers: Record<string, string> = { claude: "Claude", codex: "Codex" };
const windows: Record<string, string> = { "5h": "5-hour", weekly: "Weekly", monthly: "Monthly" };

export function UsageSection(props: { usage: ReadonlyArray<TeamUsageWindow> }) {
  if (props.usage.length === 0) return null;
  return (
    <section className="pt-3.5">
      <h3 className="mb-1.5 text-sm font-semibold">Usage</h3>
      <div className="flex flex-col gap-2">
        {props.usage.map((u) => (
          <div key={`${u.provider}:${u.window}`} className="space-y-1">
            <PercentBar
              label={`${providers[u.provider] ?? u.provider} · ${windows[u.window] ?? u.window}`}
              percent={u.usedPercent}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

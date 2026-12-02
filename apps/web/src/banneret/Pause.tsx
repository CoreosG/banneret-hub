import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PauseAction, PauseStatus } from "@t3tools/contracts";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { Button } from "../components/ui/button";
import { SettingsRow } from "../components/settings/settingsLayout";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "./workspacesStore";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:pause:status",
  tag: "banneretPause.status",
});
const change = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:pause:change",
  tag: "banneretPause.change",
});
type Entry = { status?: PauseStatus; busy?: boolean; error?: string; stop?: PauseStatus["stop"] };
export const usePause = create<Record<string, Entry>>(() => ({}));
function update(id: EnvironmentId, patch: Entry) {
  usePause.setState((state) => ({ [id]: { ...state[id], ...patch } }));
}
export async function changePause(id: EnvironmentId, input: PauseAction) {
  if (usePause.getState()[id]?.busy) return;
  update(id, { busy: true, error: "", stop: undefined });
  try {
    const result = await runAtomCommand(appAtomRegistry, change, { environmentId: id, input });
    if (result._tag !== "Success") throw new Error();
    update(id, { status: result.value, stop: result.value.stop });
  } catch {
    update(id, { error: "Could not change pause on this machine." });
  } finally {
    update(id, { busy: false });
  }
}
const unsupported = "This company's relay doesn't support pause yet";

function useSelectedRelay() {
  const workspaces = useWorkspaces();
  const active = useWorkspacesStore((state) => state.activeId);
  return workspaces.find((workspace) => workspace.id === effectiveWorkspaceId(active, workspaces))
    ?.relay?.origin;
}

export function PauseBanner({
  status,
  label,
  disabled,
  origin,
  onAction,
}: {
  status: PauseStatus;
  label: string;
  disabled: boolean;
  origin?: string;
  onAction: (action: PauseAction) => void;
}) {
  const target = status.targets?.find((company) => company.relayOrigin === origin);
  const scope = origin === undefined ? {} : { relayOrigin: origin };
  const localResume = status.localPaused && (!target?.paused || target.supported !== true);
  return (
    <section
      aria-label={status.waiting ? "Waiting for pause state" : "Paused agents"}
      className="pointer-events-auto max-h-[50vh] overflow-auto rounded-lg border border-warning/50 bg-background p-4 text-sm shadow-lg"
    >
      <div className="flex items-center gap-3">
        <PauseIcon className="size-5 text-warning" />
        <div className="grow">
          <strong>{status.waiting ? "Automatic work is waiting" : "Your agents are paused"}</strong>
          <p>{status.waiting ?? `Automatic work on ${label} waits until you resume.`}</p>
          {target?.supported === false && <p>{unsupported}</p>}
        </div>
        <Button
          disabled={
            disabled ||
            (!localResume && (!status.paused || !!target?.waiting || target?.supported === false))
          }
          onClick={() =>
            onAction(localResume ? { kind: "resumeLocal" } : { kind: "resume", ...scope })
          }
        >
          <PlayIcon />
          Resume
        </Button>
      </div>
      <div className="mt-3 flex items-center gap-3 border-t pt-2">
        <strong className="grow">Still running ({status.running.length})</strong>
        <Button
          variant="outline"
          disabled={disabled || !status.running.length}
          onClick={() => onAction({ kind: "stopAll", ...scope })}
        >
          Stop all
        </Button>
      </div>
      {status.running.map((run) => (
        <div key={run.runId} className="flex items-center gap-2 py-1">
          <span className="grow">{run.title}</span>
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() =>
              onAction({ kind: "stop", threadId: run.threadId, runId: run.runId, ...scope })
            }
          >
            <SquareIcon />
            Stop
          </Button>
        </div>
      ))}
      <div className="mt-2 border-t pt-2">Held while paused · {status.held} held</div>
    </section>
  );
}
function MachineBanner({
  id,
  label,
  selected,
}: {
  id: EnvironmentId;
  label: string;
  selected?: string;
}) {
  const entry = usePause((s) => s[id]);
  const allowed = useAtomValue(read.permissionAtom(id));
  const writable = useAtomValue(change.permissionAtom(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe changes from the MCP tool and other clients
  useEffect(() => {
    if (!allowed) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const before = usePause.getState()[id];
      const result = await runAtomCommand(appAtomRegistry, read, {
        environmentId: id,
        input: {},
      }).catch(() => null);
      if (
        current &&
        !before?.busy &&
        before === usePause.getState()[id] &&
        result?._tag === "Success"
      )
        update(id, { status: result.value });
      if (current) timer = setTimeout(() => void refresh(), 3000);
    }
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, allowed]);
  const status = entry?.status;
  const pausedTarget =
    status?.targets?.find((target) => target.relayOrigin === selected && target.paused) ??
    status?.targets?.find((target) => target.paused);
  const selectedTarget = status?.targets?.find((target) => target.relayOrigin === selected);
  const waitingTarget = status?.targets?.find((target) => target.waiting);
  const origin =
    pausedTarget?.relayOrigin ?? selectedTarget?.relayOrigin ?? waitingTarget?.relayOrigin;
  return (
    <>
      {status && (status.paused || status.waiting) && allowed && (
        <PauseBanner
          status={status}
          {...(origin && { origin })}
          label={label}
          disabled={!writable || !!entry?.busy}
          onAction={(action) => void changePause(id, action)}
        />
      )}
      {!!status?.discarded && (
        <p role="status" className="rounded bg-background p-2">
          Held messages discarded because their threads moved · {status.discarded}
        </p>
      )}
      {entry?.stop && (
        <div role="status" className="rounded bg-background p-2">
          <p>
            {entry.stop.interruptionError ??
              "Stop requested for the selected turns on this machine."}
          </p>
          <p>
            {entry.stop.pauseError
              ? `Personal pause could not be saved. This machine is paused. ${entry.stop.pauseError}`
              : "Pause saved."}
          </p>
        </div>
      )}
      {entry?.error && (
        <p role="alert" className="rounded bg-background p-2">
          {entry.error}
        </p>
      )}
    </>
  );
}
export function PauseHost() {
  const ids = useConnectedEnvironmentIds();
  const machines = useEnvironmentIdentities();
  const selected = useSelectedRelay();
  return (
    <div className="pointer-events-none fixed inset-x-4 top-10 z-40 mx-auto grid max-w-2xl gap-2">
      {ids.map((id) => (
        <MachineBanner
          key={id}
          id={id}
          {...(selected && { selected })}
          label={machines.find((m) => m.environmentId === id)?.label ?? id}
        />
      ))}
    </div>
  );
}
/** "Pause new work" and "Stop all" for one machine, for places outside the paused banner. */
export function PauseControls({
  id,
  size = "default",
}: {
  id: EnvironmentId;
  size?: "xs" | "default";
}) {
  const entry = usePause((s) => s[id]);
  const writable = useAtomValue(change.permissionAtom(id));
  // Stop all interrupts every running turn, so one click away from a chat asks first.
  const [confirming, setConfirming] = useState(false);
  const selected = useSelectedRelay();
  const [picked, setPicked] = useState("");
  const targets = entry?.status?.targets ?? [];
  const selectedTarget = targets.find((target) => target.relayOrigin === selected);
  const target =
    selectedTarget ??
    (targets.length === 1 ? targets[0] : targets.find((target) => target.relayOrigin === picked));
  const scope = target ? { relayOrigin: target.relayOrigin } : {};
  const localResume = entry?.status?.localPaused && (!target?.paused || target.supported !== true);
  const paused = target?.paused || entry?.status?.localPaused || (!target && entry?.status?.paused);
  const disabled = !writable || !!entry?.busy;
  const unavailable = target?.supported === false;
  const canChange =
    !!entry?.status && (targets.length === 0 || target?.supported === true) && !target?.waiting;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {targets.length > 1 && !selectedTarget && (
        <select
          aria-label="Company for personal pause"
          value={picked}
          onChange={(event) => setPicked(event.target.value)}
        >
          <option value="">Choose a company</option>
          {targets.map(({ relayOrigin, name }) => (
            <option key={relayOrigin} value={relayOrigin}>
              {name}
            </option>
          ))}
        </select>
      )}
      {unavailable && <span>{unsupported}</span>}
      <Button
        variant="outline"
        size={size}
        disabled={disabled || (!canChange && !localResume)}
        onClick={() =>
          void changePause(
            id,
            localResume ? { kind: "resumeLocal" } : { kind: paused ? "resume" : "pause", ...scope },
          )
        }
      >
        {paused ? "Resume" : "Pause new work"}
      </Button>
      {confirming ? (
        <div
          role="group"
          aria-label="Confirm stop all"
          className="flex flex-wrap items-center gap-2"
        >
          <span>Pause new work and interrupt every running turn on this machine?</span>
          <Button
            variant="destructive"
            size={size}
            disabled={disabled}
            onClick={() => {
              setConfirming(false);
              void changePause(id, { kind: "stopAll", ...scope });
            }}
          >
            Stop everything
          </Button>
          <Button variant="ghost" size={size} onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="outline"
          size={size}
          disabled={disabled}
          onClick={() => setConfirming(true)}
        >
          Stop all
        </Button>
      )}
    </div>
  );
}
export function PauseSetting({ id, label }: { id: EnvironmentId; label: string }) {
  return (
    <SettingsRow
      title={label}
      description="Pause new work lets running turns finish. Stop all also interrupts them."
      control={<PauseControls id={id} />}
    />
  );
}

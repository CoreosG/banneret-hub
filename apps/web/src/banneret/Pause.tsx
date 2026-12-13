import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PauseAction, PauseStatus } from "@t3tools/contracts";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { create } from "zustand";
import { Button } from "../components/ui/button";
import { StopMachineDialog, stopQuestion } from "./chat/StopMachineDialog";
import { SettingsRow } from "../components/settings/settingsLayout";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { useActiveWorkspaceId, useFeature } from "./featuresStore";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:pause:status",
  tag: "banneretPause.status",
});
const change = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:pause:change",
  tag: "banneretPause.change",
});
const changeCompany = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:pause:company",
  tag: "server.banneretCompanyPause",
});
type Entry = {
  status?: PauseStatus;
  busy?: boolean;
  error?: string;
  readError?: string;
  stop?: PauseStatus["stop"];
  noticeDismissed?: boolean | undefined;
  noticeOpener?: (() => HTMLElement | null) | undefined;
  /** The person's last company-wide change did not take. */
  companyFailed?: boolean;
  companyNoticeDismissed?: boolean | undefined;
};
export const usePause = create<Record<string, Entry>>(() => ({}));
export const pauseKey = (id: EnvironmentId, origin?: string) =>
  origin === undefined ? id : `${id}\n${origin}`;

function update(key: string, patch: Entry) {
  usePause.setState((state) => ({
    [key]: {
      ...state[key],
      ...patch,
      ...(patch.status && !patch.status.paused
        ? { noticeDismissed: undefined, noticeOpener: undefined }
        : {}),
      ...(patch.status && !patch.status.company?.paused
        ? { companyNoticeDismissed: undefined }
        : {}),
    },
  }));
}

async function refreshPause(id: EnvironmentId, origin: string | undefined, current = () => true) {
  const key = pauseKey(id, origin);
  const before = usePause.getState()[key];
  if (before?.busy) return;
  const result = await runAtomCommand(appAtomRegistry, read, {
    environmentId: id,
    input: origin === undefined ? {} : { relayOrigin: origin },
  }).catch(() => null);
  if (!current() || before !== usePause.getState()[key]) return;
  update(
    key,
    result?._tag === "Success"
      ? { status: result.value, readError: "" }
      : { readError: "Could not read pause status." },
  );
}

export async function changePause(
  id: EnvironmentId,
  input: PauseAction,
  options?: {
    noticeKey?: string;
    refreshOrigin?: string | undefined;
    opener?: () => HTMLElement | null;
  },
) {
  const key = pauseKey(id, input.relayOrigin);
  const noticeKey = options?.noticeKey ?? pauseKey(id, options?.refreshOrigin ?? input.relayOrigin);
  if (usePause.getState()[key]?.busy) return;
  const before = usePause.getState()[key];
  const focused = document.activeElement;
  const opener = options?.opener ?? (() => (focused instanceof HTMLElement ? focused : null));
  update(key, { busy: true });
  update(noticeKey, { error: "", stop: undefined });
  try {
    const result = await runAtomCommand(appAtomRegistry, change, { environmentId: id, input });
    if (result._tag !== "Success") throw new Error();
    update(key, {
      status: result.value,
      readError: "",
      ...(result.value.paused && !before?.status?.paused ? { noticeOpener: opener } : {}),
    });
    if (input.kind === "resumeLocal" && options?.refreshOrigin)
      await refreshPause(id, options.refreshOrigin);
    if (result.value.stop) update(noticeKey, { stop: result.value.stop });
  } catch {
    update(noticeKey, { error: "Could not change pause on this machine." });
  } finally {
    update(key, { busy: false });
  }
}
export async function changeCompanyPause(id: EnvironmentId, relayOrigin: string, paused: boolean) {
  const key = pauseKey(id, relayOrigin);
  if (usePause.getState()[key]?.busy) return;
  update(key, { busy: true, error: "", companyFailed: false });
  const result = await runAtomCommand(appAtomRegistry, changeCompany, {
    environmentId: id,
    input: { relayOrigin, paused },
  }).catch(() => null);
  if (result?._tag === "Success") {
    update(key, { status: result.value, readError: "", busy: false });
    return;
  }
  update(key, { busy: false });
  // The relay may have taken the change before a later step failed, so ask what holds now.
  await refreshPause(id, relayOrigin);
  if (usePause.getState()[key]?.status?.company?.paused !== paused)
    update(key, { companyFailed: true });
  else if (!paused) update(key, { error: "Could not send held messages." });
}

export function dismissCompanyNotice(key: string) {
  update(key, { companyNoticeDismissed: true });
}

/** Whether this client's person may pause and resume their whole company from this machine. */
export function useControlsCompanyPause(id: EnvironmentId, company: PauseStatus["company"]) {
  const permitted = useAtomValue(changeCompany.permissionAtom(id));
  return permitted && company?.canChange === true;
}

const unsupportedPause = "This company's relay doesn't support pause yet";

export function useSelectedRelay() {
  const workspaces = useWorkspaces();
  const active = useScopedWorkspaceChoice();
  return workspaces.find(
    (workspace) =>
      workspace.kind === "enterprise" && workspace.id === effectiveWorkspaceId(active, workspaces),
  )?.relay?.origin;
}

const usePauseChipCounts = create<Record<string, number>>(() => ({}));

export function registerPauseChip(key: string) {
  usePauseChipCounts.setState((counts) => ({ [key]: (counts[key] ?? 0) + 1 }));
  return () => {
    usePauseChipCounts.setState((counts) => {
      const { [key]: count = 0, ...rest } = counts;
      return count > 1 ? { ...rest, [key]: count - 1 } : rest;
    }, true);
  };
}

function canChangePause(status: PauseStatus | undefined, origin: string | undefined) {
  const target = status?.targets?.find((company) => company.relayOrigin === origin);
  return !!status && (origin === undefined || (target?.supported === true && !target.waiting));
}

function resumeAction(status: PauseStatus | undefined, origin: string | undefined): PauseAction {
  const target = status?.targets?.find((company) => company.relayOrigin === origin);
  return origin !== undefined &&
    status?.localPaused &&
    (!target?.paused || target.supported !== true)
    ? { kind: "resumeLocal" }
    : { kind: "resume", ...(origin !== undefined && { relayOrigin: origin }) };
}

export function pauseDescription(status: PauseStatus, origin: string | undefined, label: string) {
  if (status.waiting) return status.waiting;
  const target = status.targets?.find((entry) => entry.relayOrigin === origin);
  return target?.paused && target.supported
    ? "Automatic work is paused on all your machines in this company. Messages you send still run."
    : `Automatic work on ${label} waits until you resume.`;
}

export function usePauseActions(id: EnvironmentId) {
  const origin = useSelectedRelay();
  const workspaceId = useActiveWorkspaceId();
  const allowed = useFeature(id, workspaceId, "pause");
  const enabled = allowed && (workspaceId === null || origin !== undefined);
  const key = pauseKey(id, origin);
  const entry = usePause((state) => state[key]);
  const readable = useAtomValue(read.permissionAtom(id));
  const writable = useAtomValue(change.permissionAtom(id));
  const status = enabled && readable ? entry?.status : undefined;
  const target = status?.targets?.find((company) => company.relayOrigin === origin);
  const resume = resumeAction(status, origin);
  const canChange = canChangePause(status, origin);
  return {
    key,
    origin,
    enabled,
    status,
    noticeDismissed: entry?.noticeDismissed,
    paused: status?.paused === true,
    disabled: !writable || !!entry?.busy,
    canChange,
    resume,
    canResume: canChange || resume.kind === "resumeLocal",
    detail: !status
      ? "Waiting for pause state"
      : (status.waiting ?? (target?.supported === false ? unsupportedPause : undefined)),
  };
}

export function PauseBanner({
  status,
  label,
  disabled,
  origin,
  hideResume = false,
  onDismiss,
  onAction,
}: {
  status: PauseStatus;
  label: string;
  disabled: boolean;
  origin?: string;
  hideResume?: boolean;
  onDismiss?: (() => void) | undefined;
  onAction: (action: PauseAction) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const stopTrigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const dismissible = onDismiss !== undefined && !confirming;
  const dismiss = useEffectEvent(() => onDismiss?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen for dismissal while the pause notice is visible
  useEffect(() => {
    if (!dismissible) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) dismiss();
    }
    function onClick(event: MouseEvent) {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) dismiss();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick, true);
    };
  }, [dismissible]);
  const target = status.targets?.find((company) => company.relayOrigin === origin);
  const scope = origin === undefined ? {} : { relayOrigin: origin };
  const resume = resumeAction(status, origin);
  return (
    <section
      ref={panel}
      aria-label={status.waiting ? "Waiting for pause state" : "Your agents are paused"}
      className="pointer-events-auto max-h-[50vh] overflow-auto rounded-lg border border-warning/50 bg-background p-4 text-sm shadow-lg"
    >
      <div className="flex items-center gap-3">
        <PauseIcon className="size-5 text-warning" />
        <div className="grow">
          <strong>{status.waiting ? "Automatic work is waiting" : "Your agents are paused"}</strong>
          <p>{pauseDescription(status, origin, label)}</p>
          {target?.supported === false && <p>{unsupportedPause}</p>}
        </div>
        {!hideResume && (
          <Button
            disabled={
              disabled ||
              (resume.kind !== "resumeLocal" && (!status.paused || !canChangePause(status, origin)))
            }
            onClick={() => onAction(resume)}
          >
            <PlayIcon />
            Resume
          </Button>
        )}
      </div>
      <div className="mt-3 flex items-center gap-3 border-t pt-2">
        <strong className="grow">Still running ({status.running.length})</strong>
        <Button
          variant="outline"
          disabled={disabled || !status.running.length}
          ref={stopTrigger}
          onClick={() => setConfirming(true)}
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
      <StopMachineDialog
        company={origin !== undefined}
        open={confirming}
        onClose={() => setConfirming(false)}
        finalFocus={() => stopTrigger.current}
        stop={
          disabled || !status.running.length
            ? undefined
            : () => onAction({ kind: "stopAll", ...scope })
        }
      />
      <div className="mt-2 border-t pt-2">Held while paused · {status.held} held</div>
    </section>
  );
}
export function usePauseStatus(
  id: EnvironmentId,
  selected: string | undefined,
  poll: boolean,
  everyMs = 3000,
) {
  const connected = useConnectedEnvironmentIds().includes(id);
  const allowed = useAtomValue(read.permissionAtom(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe changes from the MCP tool and other clients
  useEffect(() => {
    if (!allowed || !connected) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      await refreshPause(id, selected, () => current);
      if (current && poll) timer = setTimeout(() => void refresh(), everyMs);
    }
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, allowed, connected, selected, poll, everyMs]);
  return allowed;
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
  const key = pauseKey(id, selected);
  const entry = usePause((state) => state[key]);
  const hasPauseChip = usePauseChipCounts((counts) => Boolean(counts[key]));
  const allowed = usePauseStatus(id, selected, true);
  const writable = useAtomValue(change.permissionAtom(id));
  const status = entry?.status;
  return (
    <>
      {status && (status.waiting || (status.paused && !entry?.noticeDismissed)) && allowed && (
        <PauseBanner
          status={status}
          hideResume={hasPauseChip}
          onDismiss={
            status.waiting
              ? undefined
              : () => {
                  update(key, { noticeDismissed: true, noticeOpener: undefined });
                  const opener = entry?.noticeOpener?.();
                  if (opener?.isConnected) opener.focus({ preventScroll: true });
                }
          }
          {...(selected && { origin: selected })}
          label={label}
          disabled={!writable || !!entry?.busy}
          onAction={(action) => void changePause(id, action, { refreshOrigin: selected })}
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
  const workspaceId = useActiveWorkspaceId();
  return (
    <div className="pointer-events-none fixed inset-x-4 top-[calc(var(--workspace-topbar-height)+0.25rem)] z-40 mx-auto grid max-w-2xl gap-2 md:[#root:has([data-banneret-tabs-frame=on])_&]:top-[calc(var(--workspace-topbar-height)*2+0.25rem)]">
      {ids.map((id) => (
        <WorkspacePauseBanner
          key={pauseKey(id, selected)}
          workspaceId={workspaceId}
          id={id}
          {...(selected && { selected })}
          label={machines.find((m) => m.environmentId === id)?.label ?? id}
        />
      ))}
    </div>
  );
}
function WorkspacePauseBanner(
  props: Parameters<typeof MachineBanner>[0] & {
    workspaceId: string | null;
  },
) {
  const enabled = useFeature(props.id, props.workspaceId, "pause");
  return enabled && (props.workspaceId === null || props.selected) ? (
    <MachineBanner {...props} />
  ) : null;
}

export function PauseRecovery({
  id,
  origin,
  showPersonalResume = true,
}: {
  id: EnvironmentId;
  origin: string | undefined;
  showPersonalResume?: boolean;
}) {
  const key = pauseKey(id, origin);
  const entry = usePause((state) => state[key]);
  const readable = usePauseStatus(id, origin, false);
  const writable = useAtomValue(change.permissionAtom(id));
  const controlsCompany = useControlsCompanyPause(id, entry?.status?.company);
  const resume = resumeAction(entry?.status, origin);
  const connected = useConnectedEnvironmentIds().includes(id);
  if (!readable) return null;
  const company = entry?.status?.company;
  const waiting = entry?.readError || entry?.status?.waiting;
  return (
    <>
      {waiting && (
        <SettingsRow
          title="Automatic work status"
          description={<span role="status">{waiting}</span>}
          control={
            <Button
              variant="outline"
              disabled={!connected || entry?.busy}
              onClick={() => void refreshPause(id, origin)}
            >
              Retry status
            </Button>
          }
        />
      )}
      {showPersonalResume && entry?.status?.paused && (
        <SettingsRow
          title="Your agents are paused"
          control={
            <Button
              variant="outline"
              disabled={
                !writable ||
                !connected ||
                entry.busy ||
                (resume.kind !== "resumeLocal" && !canChangePause(entry.status, origin))
              }
              onClick={() => void changePause(id, resume, { refreshOrigin: origin })}
            >
              Resume
            </Button>
          }
        />
      )}
      {/* Whoever can resume it does so in the Company section above. */}
      {company?.paused && !controlsCompany && (
        <SettingsRow title="Your company has paused automatic work" />
      )}
      {entry?.error && (
        <p role="alert" className="px-3 text-sm text-destructive">
          {entry.error}
        </p>
      )}
    </>
  );
}

/** "Pause new work" and "Stop all" for one machine, for places outside the paused banner. */
export function PauseControls({ id, size }: Parameters<typeof EnabledPauseControls>[0]) {
  const workspaceId = useActiveWorkspaceId();
  const enabled = useFeature(id, workspaceId, "pause");
  const selected = useSelectedRelay();
  return enabled && (workspaceId === null || selected) ? (
    <EnabledPauseControls id={id} size={size} origin={selected} />
  ) : null;
}

function EnabledPauseControls({
  id,
  origin: selected,
  size = "default",
}: {
  id: EnvironmentId;
  size?: "xs" | "default" | undefined;
  origin?: string | undefined;
}) {
  const entry = usePause((s) => s[pauseKey(id, selected)]);
  const writable = useAtomValue(change.permissionAtom(id));
  // Stop all interrupts every running turn, so one click away from a chat asks first.
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const stopTrigger = useRef<HTMLButtonElement>(null);
  const key = pauseKey(id, selected);
  const confirming = confirmingKey === key;
  const target = entry?.status?.targets?.find((candidate) => candidate.relayOrigin === selected);
  const scope = selected === undefined ? {} : { relayOrigin: selected };
  const resume = resumeAction(entry?.status, selected);
  const paused = entry?.status?.paused === true;
  const disabled = !writable || !!entry?.busy;
  const unavailable = target?.supported === false;
  const canChange = canChangePause(entry?.status, selected);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {unavailable && <span>{unsupportedPause}</span>}
      <Button
        variant="outline"
        size={size}
        disabled={disabled || (!canChange && resume.kind !== "resumeLocal")}
        onClick={(event) => {
          const trigger = event.currentTarget;
          void changePause(id, paused ? resume : { kind: "pause", ...scope }, {
            refreshOrigin: selected,
            opener: () => trigger,
          });
        }}
      >
        {paused ? "Resume" : "Pause new work"}
      </Button>
      {confirming ? (
        <div
          role="group"
          aria-label="Confirm stop all"
          className="flex flex-wrap items-center gap-2"
        >
          <span>{stopQuestion(selected !== undefined)}</span>
          <Button
            variant="destructive"
            size={size}
            disabled={disabled}
            onClick={() => {
              setConfirmingKey(null);
              void changePause(
                id,
                { kind: "stopAll", ...scope },
                {
                  opener: () => stopTrigger.current,
                },
              );
            }}
          >
            Stop everything
          </Button>
          <Button variant="ghost" size={size} onClick={() => setConfirmingKey(null)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="outline"
          size={size}
          disabled={disabled}
          ref={stopTrigger}
          onClick={() => setConfirmingKey(key)}
        >
          Stop all
        </Button>
      )}
    </div>
  );
}
export function PauseSetting({
  id,
  label,
  origin,
}: {
  id: EnvironmentId;
  label: string;
  origin: string | undefined;
}) {
  return (
    <>
      <SettingsRow
        title={label}
        description={
          // In a company workspace the relay keeps the pause for the person, so it holds all their machines.
          origin === undefined
            ? "Pause new work lets running turns finish. Stop all also interrupts them."
            : "Pause new work lets running turns finish. It holds automatic work on all your machines in this company; messages you send still run. Stop all also interrupts the turns running on this machine."
        }
        control={
          // Capped so a long line in the controls wraps there instead of squeezing the description.
          <div className="max-w-xs">
            <EnabledPauseControls id={id} origin={origin} />
          </div>
        }
      />
      <PauseRecovery id={id} origin={origin} showPersonalResume={false} />
    </>
  );
}

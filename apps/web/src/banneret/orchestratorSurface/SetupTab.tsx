// Banneret Hub: the Orchestrator surface's Setup tab: mode, schedule, checks, quiet hours, usage, and the
// machines, access and rules. It reads through the machine's own RPCs and the usage guard's feed; a section
// with no server behind it is not drawn. The server refuses a session that is not a person's, and the controls
// only stand aside for one that cannot.
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { OrchestratorWatchPatch, ScopedThreadRef } from "@t3tools/contracts";
import { SlidersHorizontalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { cn } from "../../lib/utils";
import { UsageBar } from "../usageGuard/UsageBar";
import { shortLabel, stateWord } from "../usageGuard/logic";
import { useCanChangeUsageGuard, useUsageGuard } from "../usageGuard/store";
import type { Scope } from "../threadMenu";
import { MainOrchestratorSettings } from "./MainOrchestratorSettings";
import type { OrchestratorRole } from "./role";
import { SetupLists } from "./SetupLists";
import { SurfaceNote as Note, SurfaceSection } from "./SurfaceSection";
import {
  CHECKS,
  checkPatch,
  checksSummary,
  DEFAULT_QUIET_HOURS,
  INTERVAL_CHOICES,
  modePatch,
  quietSummary,
  scheduledRows,
  scheduledSummary,
  WAITING_NOTE,
  WAKE_CHOICES,
} from "./watchModel";
import { watchCommand } from "./watchRpc";
import { useClock, useWatch } from "./watchStore";

const MODES = ["reactive", "proactive"] as const;
const selectClass =
  "h-7 rounded-md border border-input bg-background px-1.5 text-sm text-foreground disabled:opacity-60";

function Row(props: {
  readonly label: string;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 px-1 py-0.5 text-sm">
      <span className="min-w-0 flex-1">
        {props.label}
        {props.note ? (
          <small className="block text-muted-foreground text-xs">{props.note}</small>
        ) : null}
      </span>
      {props.children}
    </div>
  );
}

export function SetupTab(props: {
  readonly threadRef: ScopedThreadRef;
  readonly role: OrchestratorRole;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly scope?: Scope | null;
  readonly folded: ReadonlyArray<string>;
  readonly toggle: (section: string) => void;
  /** The clock, for "2 min ago"; tests fix it. */
  readonly now?: number;
}) {
  const { threadRef, role, workspaceId, workspaceName } = props;
  const watch = useWatch({
    environmentId: threadRef.environmentId,
    scope: workspaceId,
    threadId: threadRef.threadId,
  });
  const usage = useUsageGuard(threadRef.environmentId);
  const operate = useAtomValue(watchCommand.permissionAtom(threadRef.environmentId));
  // Controls are for a verified person's session, as the server says in the usage feed; anyone else
  // reads values. The server refuses a change from any other session regardless.
  const person = useCanChangeUsageGuard(threadRef.environmentId);
  const allowed = operate && person;
  const now = useClock(props.now);
  const status = watch.status;
  const disabled = watch.busy;
  const folded = (id: string) => props.folded.includes(id);
  const toggle = (id: string) => () => props.toggle(id);
  const kind = role.role === "main" ? "main orchestrator" : "project orchestrator";

  function change(patch: OrchestratorWatchPatch) {
    void watch.save(patch);
  }

  // Only Mode is always visible. Keep any refusal visible if another machine
  // has since switched the orchestrator back to Reactive.
  function problem(section: "mode" | "checks" | "quiet" | "notify") {
    if (!watch.error) return undefined;
    const { patch, message } = watch.error;
    if (status?.settings.mode !== "proactive" || patch.mode !== undefined)
      return section === "mode" ? message : undefined;
    if (patch.notify !== undefined) return section === "notify" ? message : undefined;
    if (patch.quietHours !== undefined || patch.maxWakesPerHour !== undefined)
      return section === "quiet" ? message : undefined;
    return section === "checks" ? message : undefined;
  }

  const accounts = (usage?.accounts ?? []).filter(
    (account) =>
      account.enabled && account.workspaces.some((view) => view.workspaceId === workspaceId),
  );
  // This workspace's own state for each account, not the most urgent one across the workspaces that use it.
  const stateHere = (account: (typeof accounts)[number]) =>
    account.workspaces.find((view) => view.workspaceId === workspaceId)?.state ?? "normal";
  const usageProblem = accounts.filter((account) => stateHere(account) !== "normal");

  return (
    <div data-testid="orchestrator-setup">
      {allowed && role.role === "main" && props.scope ? (
        <SurfaceSection
          id="agent-settings"
          title="Agent settings"
          folded={folded("agent-settings")}
          onToggle={toggle("agent-settings")}
        >
          <MainOrchestratorSettings
            key={threadRef.threadId}
            threadRef={threadRef}
            scope={props.scope}
          />
        </SurfaceSection>
      ) : null}
      {watch.unavailable ? (
        <p role="status" className="px-3.5 py-3 text-muted-foreground text-sm">
          {status
            ? "Couldn’t refresh. Showing the last saved settings. Retrying automatically."
            : "The mode could not be read. It will be tried again."}
        </p>
      ) : null}
      {status ? (
        <>
          <SurfaceSection
            id="mode"
            title="Mode"
            summary={status.settings.mode === "proactive" ? "Proactive" : "Reactive"}
            problem={problem("mode")}
            folded={folded("mode")}
            onToggle={toggle("mode")}
          >
            {allowed ? (
              <div
                role="radiogroup"
                aria-label="Orchestrator mode"
                className="flex gap-0.5 px-1 pb-1"
                onKeyDown={(event) => {
                  const step =
                    event.key === "ArrowRight" || event.key === "ArrowDown"
                      ? 1
                      : event.key === "ArrowLeft" || event.key === "ArrowUp"
                        ? -1
                        : 0;
                  if (step === 0 || disabled) return;
                  event.preventDefault();
                  const at = MODES.indexOf(status.settings.mode);
                  const next = MODES[(at + step + MODES.length) % MODES.length]!;
                  change(modePatch(status.settings, next));
                  document.getElementById(`orchestrator-mode-${next}`)?.focus();
                }}
              >
                {MODES.map((mode) => (
                  <button
                    key={mode}
                    id={`orchestrator-mode-${mode}`}
                    type="button"
                    role="radio"
                    aria-checked={status.settings.mode === mode}
                    // One stop in the tab order, on the chosen mode; the arrow keys move and choose.
                    tabIndex={status.settings.mode === mode ? 0 : -1}
                    disabled={disabled}
                    onClick={() =>
                      status.settings.mode !== mode && change(modePatch(status.settings, mode))
                    }
                    className={cn(
                      "h-7 flex-1 cursor-pointer rounded-md font-medium text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:cursor-default disabled:opacity-60",
                      status.settings.mode === mode && "bg-foreground/9 text-foreground",
                    )}
                  >
                    {mode === "reactive" ? "Reactive" : "Proactive"}
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-1 pb-1 text-sm">
                Mode: {status.settings.mode === "proactive" ? "Proactive" : "Reactive"}
              </p>
            )}
            <Note>
              {status.settings.mode === "proactive"
                ? "A watcher runs the checks below on a timer. The watcher is not an agent and uses no model usage. When a check finds a change, it wakes this orchestrator once with a short note."
                : "The default. This orchestrator works only when you talk to it. Nothing runs in the background. Turn Proactive on to set checks, quiet hours and limits."}
            </Note>
            <Note icon>
              This is the {kind} in {workspaceName}. Each orchestrator has its own mode. Templates
              and company settings never turn Proactive on.
            </Note>
            {!allowed ? (
              <Note>Only you can change the mode, from the Hub on your own machine.</Note>
            ) : null}
          </SurfaceSection>

          <SurfaceSection
            id="sched"
            title="Scheduled"
            summary={scheduledSummary(status, now)}
            folded={folded("sched")}
            onToggle={toggle("sched")}
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 px-1 py-1 text-sm">
              {scheduledRows(status, now).map(([term, value]) => (
                <div key={term} className="contents">
                  <dt className="text-muted-foreground">{term}</dt>
                  <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
            {status.waiting ? <Note>{WAITING_NOTE[status.waiting]}</Note> : null}
            {status.pendingChanges > 0 ? (
              <Note>
                {status.pendingChanges} {status.pendingChanges === 1 ? "change is" : "changes are"}{" "}
                kept for the next wake.
              </Note>
            ) : null}
            <Note>
              Pause new work and Stop all also stop the watcher's wakes. A mention from another
              owner never wakes it.
            </Note>
          </SurfaceSection>

          {status.settings.mode === "proactive" ? (
            <>
              <SurfaceSection
                id="checks"
                title="Checks"
                summary={checksSummary(status.settings)}
                problem={problem("checks")}
                folded={folded("checks")}
                onToggle={toggle("checks")}
              >
                <Row label="Check every">
                  {allowed ? (
                    <select
                      aria-label="Check every"
                      className={selectClass}
                      disabled={disabled}
                      value={status.settings.intervalMinutes}
                      onChange={(event) =>
                        change({
                          intervalMinutes: Number(
                            event.target.value,
                          ) as (typeof INTERVAL_CHOICES)[number],
                        })
                      }
                    >
                      {INTERVAL_CHOICES.map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes} {minutes === 1 ? "minute" : "minutes"}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-sm">
                      {status.settings.intervalMinutes}{" "}
                      {status.settings.intervalMinutes === 1 ? "minute" : "minutes"}
                    </span>
                  )}
                </Row>
                <p className="px-1 pt-1 text-muted-foreground text-xs">What it looks at</p>
                <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
                  {CHECKS.map(({ id, label }) => {
                    const missing = status.unavailable.includes(id);
                    return (
                      <Row
                        key={id}
                        label={label}
                        {...(missing ? { note: "Nothing to read here" } : {})}
                      >
                        {allowed ? (
                          <Switch
                            aria-label={label}
                            checked={status.settings.triggers.includes(id)}
                            disabled={disabled}
                            onCheckedChange={(on) => change(checkPatch(status.settings, id, on))}
                          />
                        ) : (
                          <span className="text-sm">
                            {status.settings.triggers.includes(id) ? "On" : "Off"}
                          </span>
                        )}
                      </Row>
                    );
                  })}
                </div>
              </SurfaceSection>

              <SurfaceSection
                id="quiet"
                title="Quiet hours and limits"
                summary={quietSummary(status.settings)}
                problem={problem("quiet")}
                folded={folded("quiet")}
                onToggle={toggle("quiet")}
              >
                <Row label="Quiet hours" note="Checks continue. Wakes wait.">
                  {allowed ? (
                    <Switch
                      aria-label="Quiet hours"
                      checked={status.settings.quietHours !== null}
                      disabled={disabled}
                      onCheckedChange={(on) =>
                        change({ quietHours: on ? DEFAULT_QUIET_HOURS : null })
                      }
                    />
                  ) : (
                    <span className="text-sm">
                      {status.settings.quietHours !== null ? "On" : "Off"}
                    </span>
                  )}
                </Row>
                {status.settings.quietHours ? (
                  allowed ? (
                    <>
                      <Row label="From, to">
                        <input
                          type="time"
                          aria-label="Quiet hours from"
                          className={selectClass}
                          disabled={disabled}
                          value={status.settings.quietHours.start}
                          onChange={(event) =>
                            event.target.value &&
                            change({
                              quietHours: {
                                start: event.target.value,
                                end: status.settings.quietHours!.end,
                              },
                            })
                          }
                        />
                        <input
                          type="time"
                          aria-label="Quiet hours to"
                          className={selectClass}
                          disabled={disabled}
                          value={status.settings.quietHours.end}
                          onChange={(event) =>
                            event.target.value &&
                            change({
                              quietHours: {
                                start: status.settings.quietHours!.start,
                                end: event.target.value,
                              },
                            })
                          }
                        />
                      </Row>
                    </>
                  ) : (
                    <Row label="From, to">
                      <span className="text-sm">
                        {status.settings.quietHours.start} to {status.settings.quietHours.end}
                      </span>
                    </Row>
                  )
                ) : null}
                <Row label="Most wakes per hour">
                  {allowed ? (
                    <select
                      aria-label="Most wakes per hour"
                      className={selectClass}
                      disabled={disabled}
                      value={status.settings.maxWakesPerHour}
                      onChange={(event) => change({ maxWakesPerHour: Number(event.target.value) })}
                    >
                      {[...new Set([...WAKE_CHOICES, status.settings.maxWakesPerHour])]
                        .toSorted((a, b) => a - b)
                        .map((count) => (
                          <option key={count} value={count}>
                            {count}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <span className="text-sm">{status.settings.maxWakesPerHour}</span>
                  )}
                </Row>
                <Note>
                  Changes found in quiet hours or beyond the hourly cap are kept and sent as one
                  wake when the limit lifts.
                </Note>
              </SurfaceSection>

              <SurfaceSection
                id="notify"
                title="Notifications"
                summary={status.settings.notify ? "On" : "Off"}
                problem={problem("notify")}
                folded={folded("notify")}
                onToggle={toggle("notify")}
              >
                <Row
                  label="Ping me when it needs me"
                  note="After a wake, the orchestrator posts an open item or a message for what it cannot do itself, and pings you only when this is on."
                >
                  {allowed ? (
                    <Switch
                      aria-label="Notify me"
                      checked={status.settings.notify}
                      disabled={disabled}
                      onCheckedChange={(notify) => change({ notify })}
                    />
                  ) : (
                    <span className="text-sm">{status.settings.notify ? "On" : "Off"}</span>
                  )}
                </Row>
              </SurfaceSection>
            </>
          ) : null}
        </>
      ) : null}

      {accounts.length > 0 ? (
        <SurfaceSection
          id="usage"
          title="Usage"
          count={accounts.length}
          summary={
            usageProblem.length === 0
              ? "All normal"
              : usageProblem
                  .map(
                    (account) =>
                      `${shortLabel(account)} · ${stateWord({ state: stateHere(account) }).toLowerCase()}`,
                  )
                  .join(" · ")
          }
          warn={usageProblem.length > 0}
          folded={folded("usage")}
          onToggle={toggle("usage")}
        >
          <div className="space-y-3 px-1 py-1">
            {accounts.map((account) => (
              <div key={account.accountKey} className="space-y-1">
                <UsageBar account={account} workspaceId={workspaceId} />
                {account.reading.kind !== "percent" ? (
                  <p className="text-muted-foreground text-xs">
                    Usage can't be read, so the guard does nothing for this account.
                  </p>
                ) : null}
                {account.readOnly ? (
                  <p className="text-muted-foreground text-xs">
                    Provided by your company. Read-only.
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <Note>
            Percent of each provider's usage window. No money amounts. Ticks mark Warn, Switch and
            Stop for {workspaceName}.
          </Note>
          <div className="px-1 pb-1">
            <Button
              size="xs"
              variant="outline"
              render={<Link to="/settings/banneret" hash="usage-guard" />}
            >
              <SlidersHorizontalIcon aria-hidden />
              Usage guard settings
            </Button>
          </div>
        </SurfaceSection>
      ) : null}
      <SetupLists
        key={`${workspaceId}\u0000${threadRef.threadId}`}
        threadRef={threadRef}
        workspaceId={workspaceId}
        relayOrigin={role.relayOrigin}
        folded={props.folded}
        toggle={props.toggle}
        now={now}
      />
    </div>
  );
}

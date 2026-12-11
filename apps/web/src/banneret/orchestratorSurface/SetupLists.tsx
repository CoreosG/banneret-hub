// Banneret Hub: the Setup tab's Machines, Access and Rules and skills. They are a verified person's to read
// and change, so nothing is drawn for any other session, and an empty section is not drawn at all. Company
// locks, company limits and the company's own instructions are not shown: the server holds none of them yet.
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef, SetupAccess, SetupRule } from "@t3tools/contracts";
import {
  ArrowLeftRightIcon,
  BookOpenIcon,
  BuildingIcon,
  LaptopIcon,
  LockIcon,
  ServerIcon,
  WrenchIcon,
  UserIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useEnrolmentView } from "../enrolmentStore";
import { machineListBlock } from "../enterprise.logic";
import { useCanChangeUsageGuard } from "../usageGuard/store";
import {
  ACCESS_GROUPS,
  accessMeta,
  accessSummary,
  HOT_PERCENT,
  MACHINE_GROUPS,
  machineMeta,
  machineProblem,
  machinesSummary,
  removalWords,
  rulesSummary,
  sourcesOf,
} from "./setupModel";
import { setupCommand } from "./setupRpc";
import { useSetupTab } from "./setupStore";
import { SurfaceNote, SurfaceSection } from "./SurfaceSection";

const Sub = (props: { readonly children: ReactNode; readonly count?: number }) => (
  <p className="flex items-center gap-1 px-1 pt-1.5 pb-0.5 font-semibold text-muted-foreground text-xs">
    {props.children}
    {props.count === undefined ? null : <span className="ml-auto font-normal">{props.count}</span>}
  </p>
);

function Item(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly dim?: boolean;
  readonly end?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className={cn("flex items-start gap-2 px-1 py-1.5 text-sm", props.dim && "opacity-70")}
      data-item=""
    >
      <span aria-hidden className="mt-0.5 shrink-0 text-muted-foreground">
        {props.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block [overflow-wrap:anywhere]">{props.title}</span>
        {props.children}
      </span>
      {props.end ? <span className="flex shrink-0 items-center gap-1">{props.end}</span> : null}
    </div>
  );
}

const Meta = (props: { readonly children: ReactNode; readonly warn?: boolean }) => (
  <span
    className={cn(
      "block text-muted-foreground text-xs [overflow-wrap:anywhere]",
      props.warn && "text-warning-foreground",
    )}
  >
    {props.children}
  </span>
);

function Meter(props: { readonly label: string; readonly percent: number }) {
  const hot = props.percent >= HOT_PERCENT;
  return (
    <span className={cn("flex items-center gap-1", hot && "text-warning-foreground")}>
      {props.label}
      <span
        role="meter"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={props.percent}
        className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10"
      >
        <span
          className={cn("block h-full", hot ? "bg-warning" : "bg-foreground/50")}
          style={{ width: `${props.percent}%` }}
        />
      </span>
      <span className="tabular-nums">{props.percent}%</span>
    </span>
  );
}

function RuleRow({ rule }: { readonly rule: SetupRule }) {
  return (
    <Item
      icon={
        rule.skill ? <WrenchIcon className="size-3.5" /> : <BookOpenIcon className="size-3.5" />
      }
      title={rule.title}
      end={
        <>
          {rule.locked ? <LockIcon aria-label="Locked by the company" className="size-3" /> : null}
          <span
            className={cn(
              "rounded-md bg-foreground/8 px-1.5 py-0.5 text-muted-foreground text-xs",
              rule.source === "Company" && "bg-info/12 text-info-foreground",
            )}
          >
            {rule.source}
          </span>
        </>
      }
    >
      {rule.description ? <Meta>{rule.description}</Meta> : null}
    </Item>
  );
}

export function SetupLists(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceId: string;
  /** The company's relay; empty in Default. */
  readonly relayOrigin: string;
  readonly folded: ReadonlyArray<string>;
  readonly toggle: (section: string) => void;
  /** The clock, for "2 h ago"; the tab's own. */
  readonly now: number;
}) {
  const { threadRef, workspaceId, now } = props;
  const operate = useAtomValue(setupCommand.permissionAtom(threadRef.environmentId));
  // Only a verified person's session reads these, as the server says in the usage feed; the server refuses
  // any other session regardless, so nothing is read, and nothing is drawn, for it.
  const person = useCanChangeUsageGuard(threadRef.environmentId);
  const relay = useEnrolmentView(threadRef.environmentId, props.relayOrigin || null);
  const { tab, busy, error, remove, relayBlock } = useSetupTab(
    { environmentId: threadRef.environmentId, scope: workspaceId, threadId: threadRef.threadId },
    operate && person,
    machineListBlock(relay?.health),
  );
  const [source, setSource] = useState<SetupRule["source"] | null>(null);
  // The entry a person is asked to confirm removing, by its ref.
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!tab) return null;
  const folded = (id: string) => props.folded.includes(id);
  const toggle = (id: string) => () => props.toggle(id);
  const personal = workspaceId === "personal";

  const machines = machinesSummary(tab.machines);
  const unlisted = relayBlock?.mayStillList && tab.machines.length > 0 ? null : relayBlock;
  const access = accessSummary(tab.access);
  const sources = sourcesOf(tab.rules);
  // A choice the list no longer has (another workspace, or the last of its rules gone) is All.
  const chosen = source !== null && sources.includes(source) ? source : null;
  const shown = chosen === null ? tab.rules : tab.rules.filter((rule) => rule.source === chosen);
  const instructions = shown.filter((rule) => !rule.skill);
  const skills = shown.filter((rule) => rule.skill);

  return (
    <>
      {unlisted ? (
        <SurfaceSection
          id="machines"
          title="Machines"
          summary={unlisted.summary}
          warn
          folded={folded("machines")}
          onToggle={toggle("machines")}
        >
          <SurfaceNote icon>Company machines can't be listed: {unlisted.reason}.</SurfaceNote>
        </SurfaceSection>
      ) : tab.machines.length > 0 ? (
        <SurfaceSection
          id="machines"
          title="Machines"
          count={tab.machines.length}
          summary={machines.text}
          warn={machines.warn}
          folded={folded("machines")}
          onToggle={toggle("machines")}
        >
          {MACHINE_GROUPS.map(({ group, title }) => {
            const rows = tab.machines.filter((machine) => machine.group === group);
            return rows.length === 0 ? null : (
              <div key={group}>
                <Sub>
                  {group === "company" ? (
                    <BuildingIcon aria-hidden className="size-3" />
                  ) : (
                    <UserIcon aria-hidden className="size-3" />
                  )}
                  {title}
                </Sub>
                {rows.map((machine) => (
                  <Item
                    key={machine.id}
                    dim={!machine.online}
                    icon={
                      machine.group === "own" ? (
                        <LaptopIcon className="size-3.5" />
                      ) : (
                        <ServerIcon className="size-3.5" />
                      )
                    }
                    title={machine.name}
                    end={
                      <span
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-xs",
                          machine.online
                            ? "bg-success/12 text-success-foreground"
                            : "bg-foreground/8 text-muted-foreground",
                        )}
                      >
                        {machine.online ? "Online" : "Offline"}
                      </span>
                    }
                  >
                    {machine.online ? null : <Meta warn>{machineMeta(machine, now)}</Meta>}
                    {machine.online &&
                    (machine.loadPercent !== null || machine.diskPercent !== null) ? (
                      <span className="flex flex-wrap gap-x-3 text-muted-foreground text-xs">
                        {machine.loadPercent === null ? null : (
                          <Meter label="Load" percent={machine.loadPercent} />
                        )}
                        {machine.diskPercent === null ? null : (
                          <Meter label="Disk" percent={machine.diskPercent} />
                        )}
                      </span>
                    ) : null}
                    {machine.warning !== null && machineProblem(machine) ? (
                      <Meta warn>{machine.warning}</Meta>
                    ) : null}
                  </Item>
                ))}
              </div>
            );
          })}
          {personal ? (
            <p className="px-1 py-1 text-muted-foreground text-xs">
              No company limits apply to your own devices.
            </p>
          ) : null}
        </SurfaceSection>
      ) : null}

      {tab.access.length > 0 ? (
        <SurfaceSection
          id="access"
          title="Access"
          count={tab.access.length}
          summary={access.text}
          warn={access.warn}
          folded={folded("access")}
          onToggle={toggle("access")}
        >
          {ACCESS_GROUPS.map(({ direction, title }) => {
            const rows = tab.access.filter((entry: SetupAccess) => entry.direction === direction);
            return rows.length === 0 ? null : (
              <div key={direction}>
                <Sub>{title}</Sub>
                {rows.map((entry) => {
                  const id = JSON.stringify(entry.ref);
                  const asking = confirming === id;
                  return (
                    <Item
                      key={id}
                      dim={entry.state === "expired"}
                      icon={<ArrowLeftRightIcon className="size-3.5" />}
                      title={entry.title}
                      end={
                        asking ? (
                          <>
                            <Button
                              size="xs"
                              variant="destructive-outline"
                              disabled={busy}
                              onClick={() => {
                                setConfirming(null);
                                void remove(entry.ref);
                              }}
                            >
                              Remove access
                            </Button>
                            <Button size="xs" variant="outline" onClick={() => setConfirming(null)}>
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            aria-label={`Remove access: ${entry.title}`}
                            onClick={() => setConfirming(id)}
                          >
                            Remove
                          </Button>
                        )
                      }
                    >
                      <Meta warn={entry.state === "expired"}>{accessMeta(entry, now)}</Meta>
                      {asking ? (
                        <span role="status" className="block text-xs [overflow-wrap:anywhere]">
                          {removalWords(entry)}
                        </span>
                      ) : null}
                    </Item>
                  );
                })}
              </div>
            );
          })}
          {error ? (
            <p role="alert" className="px-1 py-1 text-destructive-foreground text-xs">
              {error}
            </p>
          ) : null}
        </SurfaceSection>
      ) : null}

      {tab.rules.length > 0 ? (
        <SurfaceSection
          id="rules"
          title="Rules and skills"
          count={tab.rules.length}
          summary={rulesSummary(tab.rules)}
          folded={folded("rules")}
          onToggle={toggle("rules")}
        >
          {sources.length > 1 ? (
            <div role="radiogroup" aria-label="Source" className="flex flex-wrap gap-0.5 px-1 pb-1">
              {[null, ...sources].map((choice) => (
                <button
                  key={choice ?? "all"}
                  type="button"
                  role="radio"
                  aria-checked={chosen === choice}
                  onClick={() => setSource(choice)}
                  className={cn(
                    "h-6 cursor-pointer rounded-md px-2 text-muted-foreground text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                    chosen === choice && "bg-foreground/9 font-medium text-foreground",
                  )}
                >
                  {choice ?? "All"}
                </button>
              ))}
            </div>
          ) : null}
          {personal && !tab.rules.some((rule) => rule.source === "Company") ? (
            <p className="px-1 py-1 text-muted-foreground text-xs">
              No company rules apply in the Default workspace.
            </p>
          ) : null}
          {instructions.length > 0 ? (
            <>
              <Sub count={instructions.length}>Instructions</Sub>
              {instructions.map((rule) => (
                <RuleRow key={`${rule.source}:${rule.title}`} rule={rule} />
              ))}
            </>
          ) : null}
          {skills.length > 0 ? (
            <>
              <Sub count={skills.length}>Skills</Sub>
              {skills.map((rule) => (
                <RuleRow key={`${rule.source}:${rule.title}`} rule={rule} />
              ))}
            </>
          ) : null}
        </SurfaceSection>
      ) : null}
    </>
  );
}

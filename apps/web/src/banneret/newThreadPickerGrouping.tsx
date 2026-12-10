// Banneret Hub: the New thread picker's "Group by machine" switch, off by default and remembered
// per person on this device. When it is on, the picker lists one group per machine, pinned ones
// first; a machine not heard from leaves one quiet line unless it is expected to be silent. The
// numbered shortcuts count project rows only, in the order shown.
import { useAtomValue } from "@effect/atom-react";
import { createWorkspaceConnectionAtoms } from "@t3tools/client-runtime/state/workspace";
import { DEFAULT_WORKSPACE_LABEL, THREAD_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts";
import { type ReactElement, type ReactNode, isValidElement, useEffect, useState } from "react";
import { create } from "zustand";

import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteView,
} from "../components/CommandPalette.logic";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { Switch } from "../components/ui/switch";
import {
  COMMAND_PALETTE_META_ICON_CLASS,
  CommandPaletteMetaDot,
} from "../components/ThreadCommandSubtitle";
import { environmentCatalog } from "../connection/catalog";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useLinkedEnvironments } from "../state/peerLinks";
import { environmentPresentations } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { linkHealth } from "./pickerLinkHealth";
import { noProjectName } from "./sidebarProjectSnapshots";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

/** The picker's list group, as the palette names it. */
const PROJECTS_GROUP = "projects";
const PREFIX = "new-thread-in:";
export const NO_PROJECT_ON = `${PREFIX}no-project-on:`;
const NOT_HEARD_FROM = `${PREFIX}not-heard-from:`;
const STORAGE_KEY = "banneret:new-thread-picker:group-by-machine";

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export const useGroupByMachineStore = create<{ readonly on: boolean }>(() => ({
  on: readStored(),
}));

function toggleGroupByMachine() {
  const on = !useGroupByMachineStore.getState().on;
  useGroupByMachineStore.setState({ on });
  try {
    if (on) localStorage.setItem(STORAGE_KEY, "1");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private windows keep working, just without remembering.
  }
}

export interface PickerMachine {
  readonly environmentId: string;
  readonly label: string;
  readonly primary: boolean;
  /** When this client first found the machine silent; null while it answers. */
  readonly silentSince: number | null;
  /** Pinned on this device: listed ahead of the other machines. */
  readonly pinned?: boolean;
  /** Often offline and silent now, while another machine can take the work: not reported. */
  readonly expectedSilent?: boolean;
  /** The machine it is linked through, when this client knows it only by a link. */
  readonly via?: string;
}

type Row = CommandPaletteGroup["items"][number];

const MINUTE = 60_000;

/** "Not heard from for 2 hours": the machine status word of the glossary, never "offline". */
export function notHeardFromText(silentSince: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - silentSince) / MINUTE);
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`;
  if (minutes < 1) return "Not heard from for less than a minute";
  if (minutes < 60) return `Not heard from for ${unit(minutes, "minute")}`;
  if (minutes < 60 * 24) return `Not heard from for ${unit(Math.floor(minutes / 60), "hour")}`;
  return `Not heard from for ${unit(Math.floor(minutes / (60 * 24)), "day")}`;
}

function isNoProjectRow(item: Row): boolean {
  return item.value.startsWith(`${PREFIX}no-project`);
}

function isProjectRow(item: Row): boolean {
  return item.kind === "action" && !isNoProjectRow(item) && !item.value.startsWith(NOT_HEARD_FROM);
}

/** The picker's numbered shortcuts: project rows only, top to bottom as shown. */
export function numberProjectRows<T extends Row>(items: ReadonlyArray<T>): T[] {
  let next = 0;
  return items.map((item) => {
    const { shortcutCommand, ...plain } = item;
    if (!isProjectRow(item)) {
      return shortcutCommand === "chat.newWithoutProject" ? item : (plain as T);
    }
    const command = THREAD_JUMP_KEYBINDING_COMMANDS[next++];
    return (command ? { ...plain, shortcutCommand: command } : plain) as T;
  });
}

/**
 * One group per machine: pinned machines first, and then, among the pinned and again among the
 * rest, this machine, machines that answer A to Z, and machines not heard from. A machine not
 * heard from shows no rows, only its line when it has one. Rows that belong to no known machine
 * leave the list unchanged (null).
 */
export function groupByMachine(input: {
  readonly items: ReadonlyArray<Row>;
  readonly machines: ReadonlyArray<PickerMachine>;
  readonly noProjectTitle: (environmentId: string) => string;
}): CommandPaletteGroup[] | null {
  const titles = new Map(input.machines.map((m) => [input.noProjectTitle(m.environmentId), m]));
  const owner = (item: Row) => {
    if (item.value.startsWith(NO_PROJECT_ON)) {
      return input.machines.find((m) => item.value === `${NO_PROJECT_ON}${m.environmentId}`);
    }
    if (item.value.startsWith(NOT_HEARD_FROM)) {
      return input.machines.find((m) => item.value === `${NOT_HEARD_FROM}${m.environmentId}`);
    }
    if (item.value === `${PREFIX}no-project`) return titles.get(String(item.title));
    return input.machines.find((m) => item.value.startsWith(`${PREFIX}${m.environmentId}:`));
  };
  const owned = input.items.map((item) => ({ item, machine: owner(item) }));
  if (owned.some(({ machine }) => machine === undefined)) return null;
  const order = input.machines.toSorted(
    (a, b) =>
      Number(b.pinned === true) - Number(a.pinned === true) ||
      Number(a.silentSince !== null) - Number(b.silentSince !== null) ||
      Number(b.primary) - Number(a.primary) ||
      a.label.localeCompare(b.label),
  );
  const groups = order.flatMap((machine): CommandPaletteGroup[] => {
    const mine = owned.filter((entry) => entry.machine === machine).map(({ item }) => item);
    const silent = machine.silentSince !== null;
    const items = silent
      ? mine.filter((item) => item.value.startsWith(NOT_HEARD_FROM))
      : [...mine.filter(isNoProjectRow), ...mine.filter(isProjectRow)];
    return items.length === 0
      ? []
      : [{ value: `${PROJECTS_GROUP}:${machine.environmentId}`, label: machine.label, items }];
  });
  const numbered = numberProjectRows(groups.flatMap((group) => group.items));
  let at = 0;
  return groups.map((group) => ({
    ...group,
    items: group.items.map(() => numbered[at++] as Row),
  }));
}

/**
 * The lines the silent machines leave in a grouped picker. A machine that is often offline is
 * expected to be silent, as upstream treats it, so it leaves none.
 */
export function notHeardFromRows(
  machines: ReadonlyArray<PickerMachine>,
  now: number,
): CommandPaletteActionItem[] {
  return machines
    .filter((machine) => machine.silentSince !== null && machine.expectedSilent !== true)
    .map((machine) => notHeardFromRow(machine, now));
}

/** The line a machine not heard from leaves in a grouped picker. */
export function notHeardFromRow(machine: PickerMachine, now: number): CommandPaletteActionItem {
  return {
    kind: "action",
    value: `${NOT_HEARD_FROM}${machine.environmentId}`,
    searchTerms: [],
    title: notHeardFromText(machine.silentSince ?? now, now),
    description:
      machine.via === undefined
        ? "Its projects show here again when it reconnects."
        : `Linked through ${machine.via}; not answering.`,
    icon: <EnvironmentMachineIcon aria-hidden kind="server" className="size-4 opacity-60" />,
    disabled: true,
    run: async () => undefined,
  };
}

const silentSince = new Map<string, number>();

// Upstream's summaries carry each machine's pin, and its rule for the often-offline machines a
// workspace does not wait for or report.
const connections = createWorkspaceConnectionAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  networkStatusValueAtom: environmentCatalog.networkStatusValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
});

/**
 * The machines this machine links to that this client has not added: known only through a link.
 * Whether each answers comes from listing the links, which asks every linked machine, so it is read
 * only while grouping is switched on, and reused for a while (pickerLinkHealth.ts); until then each
 * counts as answering.
 */
function useLinkOnlyMachines(withHealth: boolean) {
  const identities = useEnvironmentIdentities();
  const primary = usePrimaryEnvironmentId();
  const names = useLinkedEnvironments(primary);
  const list = useEnvironmentQuery(
    withHealth && primary !== null && names.size > 0
      ? linkHealth({ environmentId: primary, input: {} })
      : null,
  );
  const added = new Set<string>(identities.map((entry) => entry.environmentId));
  const status = new Map((list.data?.links ?? []).map((link) => [link.environmentId, link.status]));
  return [...names]
    .filter(([environmentId]) => !added.has(environmentId))
    .map(([environmentId, label]) => ({
      environmentId,
      label,
      answering: (status.get(environmentId) ?? "reachable") === "reachable",
    }));
}

/** Every linked machine, with how long this client has found it silent, and the time that was read. */
export function usePickerMachines(): { readonly machines: PickerMachine[]; readonly now: number } {
  const identities = useEnvironmentIdentities();
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const linkOnly = useLinkOnlyMachines(useGroupByMachineStore((state) => state.on));
  const summaries = useAtomValue(connections.environmentsAtom);
  const expectedSilent: ReadonlySet<string> = useAtomValue(connections.leftOutEnvironmentIdsAtom);
  const pinned = new Set<string>(
    summaries.filter((entry) => entry.isPinned).map((entry) => entry.environmentId),
  );
  // Read once per picker, so the line does not tick while the person reads it.
  const [now] = useState(Date.now);
  const name = (environmentId: string, label: string) =>
    label.trim() || (environmentId === primary ? "This machine" : "Unnamed machine");
  const via = name(primary ?? "", identities.find((e) => e.environmentId === primary)?.label ?? "");
  const machine = (environmentId: string, label: string, answering: boolean, linked = false) => {
    if (answering) silentSince.delete(environmentId);
    else if (!silentSince.has(environmentId)) silentSince.set(environmentId, now);
    return {
      environmentId,
      label: name(environmentId, label),
      primary: environmentId === primary,
      silentSince: silentSince.get(environmentId) ?? null,
      pinned: pinned.has(environmentId),
      expectedSilent: expectedSilent.has(environmentId),
      ...(linked ? { via } : {}),
    };
  };
  const machines = [
    ...identities.map(({ environmentId, label }) =>
      machine(environmentId, label, connected.includes(environmentId)),
    ),
    ...linkOnly.map((link) => machine(link.environmentId, link.label, link.answering, true)),
  ];
  return { machines, now };
}

/** True when the picker offers the switch: another machine is added here or linked from this one. */
export function useGroupingAvailable(): boolean {
  const added = useEnvironmentIdentities().length;
  const linkOnly = useLinkOnlyMachines(false).length;
  return added > 1 || linkOnly > 0;
}

/** The displayed groups, grouped by machine when the person chose it; shortcuts renumbered either way. */
export function useMachineGrouping(): (
  groups: ReadonlyArray<CommandPaletteGroup>,
) => ReadonlyArray<CommandPaletteGroup> {
  const on = useGroupByMachineStore((state) => state.on);
  const available = useGroupingAvailable();
  const { machines } = usePickerMachines();
  const primary = usePrimaryEnvironmentId();
  const labels = new Map(machines.map((m) => [m.environmentId, m.label] as const));
  const context = {
    primaryEnvironmentId: primary,
    resolveEnvironmentLabel: (environmentId: string) => labels.get(environmentId) ?? null,
  };
  return (groups) =>
    groups.flatMap((group) => {
      if (group.value !== PROJECTS_GROUP) return [group];
      const split =
        on && available
          ? groupByMachine({
              items: group.items,
              machines,
              noProjectTitle: (id) => noProjectName(id as never, context as never),
            })
          : null;
      return split ?? [{ ...group, items: numberProjectRows(group.items) }];
    });
}

/** The active workspace's name, which the picker's rows show in place of a folder path. */
export function useActiveWorkspaceName(): string {
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  const id = effectiveWorkspaceId(activeId, workspaces);
  return workspaces.find((workspace) => workspace.id === id)?.name ?? DEFAULT_WORKSPACE_LABEL;
}

interface UpstreamDescription {
  readonly location?: { readonly kind: string; readonly label: string; readonly machine: never };
  readonly current?: boolean;
}

/** A project row's second line: Current, the machine (flat list only), and the workspace. */
export function withWorkspaceDescription<T extends Row>(
  item: T,
  workspace: string,
  showMachine: boolean,
): T {
  const old: ReactNode = item.description;
  const props = isValidElement(old) ? (old as ReactElement<UpstreamDescription>).props : null;
  if (props === null) return item;
  const machine =
    showMachine && props.location ? (
      <span className="inline-flex min-w-0 items-center gap-1">
        {props.location.kind === "remote" ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={props.location.machine}
            className={COMMAND_PALETTE_META_ICON_CLASS}
          />
        ) : null}
        <span className="truncate">{props.location.label}</span>
      </span>
    ) : null;
  const description = (
    <span className="flex min-w-0 items-center gap-1">
      {props.current ? (
        <>
          <span className="shrink-0">Current</span>
          <CommandPaletteMetaDot />
        </>
      ) : null}
      {machine ? (
        <>
          {machine}
          <CommandPaletteMetaDot />
        </>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{workspace}</span>
    </span>
  );
  return { ...item, description };
}

function GroupByMachineSwitch() {
  const on = useGroupByMachineStore((state) => state.on);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window key listener for Alt+G, held while the switch is mounted
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "KeyG" || !event.altKey) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      toggleGroupByMachine();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <label className="flex items-center gap-2 text-foreground text-xs">
      Group by machine
      <Switch
        size="sm"
        aria-keyshortcuts="Alt+G"
        checked={on}
        onCheckedChange={toggleGroupByMachine}
      />
    </label>
  );
}

function SwitchWhenAvailable() {
  return useGroupingAvailable() ? <GroupByMachineSwitch /> : null;
}

/** The footer's trailing slot while the picker's list is showing; nothing elsewhere. */
export function machineSwitch(view: CommandPaletteView | null): ReactElement | null {
  return view?.groups[0]?.value === PROJECTS_GROUP ? <SwitchWhenAvailable /> : null;
}

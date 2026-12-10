// Banneret Hub: the New thread picker's No project rows. Every machine that offers a No project
// home gets one, named like its sidebar folder ("No project · <machine>", never a folder path).
// The row the shortcut starts comes first, the other machines after it: pinned ones, then by name.
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts";

import type { CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import {
  NO_PROJECT_ON,
  notHeardFromRows,
  useActiveWorkspaceName,
  useGroupByMachineStore,
  useGroupingAvailable,
  usePickerMachines,
  withWorkspaceDescription,
} from "./newThreadPickerGrouping";
import { noProjectName } from "./sidebarProjectSnapshots";

export function useNoProjectRows(
  items: ReadonlyArray<CommandPaletteActionItem>,
): CommandPaletteActionItem[] {
  const environments = useEnvironmentIdentities();
  const groupingOn = useGroupByMachineStore((state) => state.on);
  const groupingAvailable = useGroupingAvailable();
  const grouped = groupingOn && groupingAvailable;
  const { machines: pickerMachines, now } = usePickerMachines();
  const workspace = useActiveWorkspaceName();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { activeThread, activeDraftThread } = useHandleNewThread();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  const at = items.findIndex((item) => item.shortcutCommand === "chat.newWithoutProject");
  const home = items[at];
  // The palette aims its No project row with the same call.
  const target = scratchEnvironmentId(
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null,
  );
  // Rows name the workspace in place of a folder path.
  const projects = items.map((item) =>
    item.value.startsWith("new-thread-in:no-project")
      ? item
      : withWorkspaceDescription(item, workspace, !grouped),
  );
  if (home === undefined || target === null) return projects;
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label] as const));
  const machines = {
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId: EnvironmentId) => labels.get(environmentId) ?? null,
  };
  const { shortcutCommand: _shortcut, ...plain } = home;
  const row = (environmentId: EnvironmentId, base: Omit<CommandPaletteActionItem, "title">) => {
    const title = noProjectName(environmentId, machines);
    return { ...base, title, searchTerms: [...home.searchTerms, title] };
  };
  const pinned = new Set(
    pickerMachines
      .filter((machine) => machine.pinned)
      .map((machine) => `${NO_PROJECT_ON}${machine.environmentId}`),
  );
  const byName = environments
    .filter(
      ({ environmentId }) =>
        environmentId !== target && scratchWorkspaceRootFor(environmentId) !== null,
    )
    .map(({ environmentId }) =>
      row(environmentId, {
        ...plain,
        value: `${NO_PROJECT_ON}${environmentId}`,
        run: () => startScratchThread(environmentId),
      }),
    )
    .toSorted((a, b) => String(a.title).localeCompare(String(b.title)));
  const others = orderPinnedEnvironmentsFirst(byName, (item) => pinned.has(item.value));
  // A machine not heard from leaves one quiet line at the end, and only in the grouped list.
  const silent = grouped ? notHeardFromRows(pickerMachines, now) : [];
  return [
    ...projects.slice(0, at),
    row(target, home),
    ...others,
    ...projects.slice(at + 1),
    ...silent,
  ];
}

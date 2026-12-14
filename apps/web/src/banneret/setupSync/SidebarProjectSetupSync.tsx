import type { ContextMenuItem, ContextMenuSource, LocalApi } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { ComponentProps as ReactComponentProps } from "react";
import { SidebarProjectFolderHeader as BaseFolderHeader } from "../../components/sidebar/SidebarProjectFolderHeader";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectOrchestratorRow } from "../ProjectOrchestratorRow";
import { StatusButton } from "./Panel";
import { useSetupSync } from "./Settings";

function settingsTarget(group: SidebarProjectSnapshot, details?: true) {
  return {
    to: "/settings/agent-setup-sync" as const,
    search: {
      machine: group.environmentId,
      project: group.projectKey,
      checkout: group.memberProjects.find(
        (member) => member.id === group.id && member.environmentId === group.environmentId,
      )?.physicalProjectKey,
      ...(details ? { syncDetails: true } : {}),
    },
  };
}

export function projectSetupMenu<T extends string>(
  api: LocalApi,
  group: SidebarProjectSnapshot,
  navigate: (target: ReturnType<typeof settingsTarget>) => void,
) {
  return async (
    items: readonly ContextMenuItem<T>[],
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const clicked = await api.contextMenu.show(
      [...items, { id: "agent-setup-sync", label: "Sync agent setup" }] as readonly ContextMenuItem<
        T | "agent-setup-sync"
      >[],
      position,
      source,
    );
    if (clicked !== "agent-setup-sync") return clicked as T | null;
    navigate(settingsTarget(group));
    return null;
  };
}

export { sidebarFolderRowId } from "../../components/sidebar/SidebarProjectFolderHeader";

/** The folder header, then the project's orchestrator row while the folder is open; closed, it still keeps the thread out of the list. */
export function SidebarProjectFolderHeader(props: ReactComponentProps<typeof BaseFolderHeader>) {
  return (
    <>
      <SyncedFolderHeader {...props} />
      <ProjectOrchestratorRow group={props.group} collapsed={props.collapsed} />
    </>
  );
}

function SyncedFolderHeader(props: ReactComponentProps<typeof BaseFolderHeader>) {
  const { group } = props;
  const navigate = useNavigate();
  const { view, readState } = useSetupSync(group.environmentId, group.id);
  if (readState || !view?.enabled) return <BaseFolderHeader {...props} />;
  return (
    <li className="relative mt-2 list-none first:mt-0">
      <ul className="m-0 list-none p-0 [&_button[data-sidebar-row]]:pr-24">
        <BaseFolderHeader {...props} />
      </ul>
      <span className="absolute inset-y-0 right-16 flex items-center">
        <StatusButton view={view} onClick={() => void navigate(settingsTarget(group, true))} />
      </span>
    </li>
  );
}

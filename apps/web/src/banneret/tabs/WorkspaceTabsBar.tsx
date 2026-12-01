// Banneret Hub: "Tabs show: Workspaces": a tab for Personal and one for every workspace the
// switcher lists, in its order. The selected tab is the active workspace. A click switches to it,
// as the switcher does, and brings back the route last shown there. A tab cannot be closed or
// moved: it leaves when its workspace does.
import { useRouter } from "@tanstack/react-router";
import { useRef } from "react";

import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { effectiveWorkspaceId } from "../workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "../workspacesStore";
import { moveTabFocus, tabClassName, TabStrip, TabTitle, useKeepTabInView } from "./tabStrip";
import { workspaceTabs, type WorkspaceTab } from "./workspaceTabs.logic";
import { selectWorkspaceTab } from "./workspaceTabsActions";

function WorkspaceTabItem(props: {
  tab: WorkspaceTab;
  active: boolean;
  /** The names of the other tabs in the bar. */
  otherTitles: ReadonlyArray<string>;
  onSelect: () => void;
}) {
  const { tab, active } = props;
  const itemRef = useRef<HTMLDivElement | null>(null);
  useKeepTabInView(itemRef, active);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            ref={itemRef}
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            aria-label={tab.name}
            className={tabClassName({ active, offline: false, dragging: false, closable: false })}
            onClick={props.onSelect}
            onKeyDown={(event) => {
              moveTabFocus(event);
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                props.onSelect();
              }
            }}
          />
        }
      >
        <TabTitle title={tab.name} titles={props.otherTitles} />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{tab.name}</TooltipPopup>
    </Tooltip>
  );
}

export function WorkspaceTabsBar() {
  const router = useRouter();
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(
    useWorkspacesStore((state) => state.activeId),
    workspaces,
  );
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const tabs = workspaceTabs(workspaces);
  const titles = tabs.map((tab) => tab.name);

  return (
    <TabStrip label="Workspace tabs">
      {tabs.map((tab, position) => (
        <WorkspaceTabItem
          key={tab.key}
          tab={tab}
          active={tab.id === activeId}
          otherTitles={titles.toSpliced(position, 1)}
          onSelect={() =>
            void selectWorkspaceTab(router, tab.id, { primary, connected }).catch(
              (error: unknown) => {
                console.error("Could not open a workspace tab", error);
                toastManager.add({ type: "error", title: `Could not open ${tab.name}.` });
              },
            )
          }
        />
      ))}
    </TabStrip>
  );
}

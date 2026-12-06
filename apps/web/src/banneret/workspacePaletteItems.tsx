// Banneret Hub: "Switch workspace…", "New workspace…", "Show/Hide tabs bar" and, while a company is
// shown, "Search the company…" in the command palette.
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useCommandPaletteShowPortsItem } from "../components/ports/showPortsCommand";
import { usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { useWorkspaceFeatures } from "./featuresStore";
import { changePause, pauseKey, usePause } from "./Pause";
import { reviewMyWorkflow } from "./workflowPalette";
import { openSetupFor } from "./OrchestratorSetup";
import { useNoProjectRows } from "./newThreadPickerRows";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { relayKey } from "./enrolmentStore";
import { scopeOf } from "./threadMenu";
import { useEnvironmentFeed } from "./relayFeedStore";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { chatsHref } from "./chat/chatLinks";
import {
  ClipboardCheckIcon,
  HashIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  PauseIcon,
  LayersIcon,
  PanelTopIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { getCommandPaletteOpener } from "../commandPaletteStore";
import { openCompanySearch, useCompanySearchStore } from "./companySearchStore";
import { setTabsHidden, useTabsStore } from "./tabs/tabsStore";
import { effectiveWorkspaceId } from "./workspaces.logic";
import {
  openWorkspaceDialog,
  setActiveWorkspace,
  useWorkspaces,
  useWorkspacesStore,
} from "./workspacesStore";

/**
 * Resolves once the palette has left the screen (about a second at most), so its focus return lands
 * before a dialog opened from it takes focus, not after.
 */
function paletteGone(): Promise<void> {
  return new Promise((resolve) => {
    let frames = 0;
    const check = () => {
      if (!isCommandPaletteOpen() || frames++ > 60) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
}

export function useBanneretPaletteItems(
  panelRef: ScopedThreadRef | null,
): Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> {
  const showPorts = useCommandPaletteShowPortsItem({ panelRef });
  const navigate = useNavigate();
  const machine = usePrimaryEnvironmentId();
  const workspaces = useWorkspaces();
  const tabsHidden = useTabsStore((state) => state.hidden);
  const searchAvailable = useCompanySearchStore((state) => state.available);
  const activeId = effectiveWorkspaceId(
    useWorkspacesStore((state) => state.activeId),
    workspaces,
  );
  // Only a company workspace has a main orchestrator chat.
  const relayOrigin = workspaces.find((w) => w.id === activeId && w.kind === "enterprise")?.relay
    ?.origin;
  const featureOn = useWorkspaceFeatures(machine, activeId);
  const pauseEnabled = featureOn("pause");
  const orchestratorsEnabled = featureOn("orchestrators");
  const pause = usePause((s) => machine && s[pauseKey(machine, relayOrigin)]?.status);
  const pauseTarget = pause?.targets?.find((target) => target.relayOrigin === relayOrigin);
  const localResume = relayOrigin !== undefined && pause?.localPaused && !pauseTarget?.paused;
  const pauseAvailable =
    localResume ||
    (!pause?.waiting && (relayOrigin === undefined || pauseTarget?.supported === true));
  const isPaused = pause?.paused === true;
  const relayFeed = useEnvironmentFeed(
    machine && relayOrigin ? { environmentId: machine, relayOrigin } : null,
  );
  // Only Personal and company workspaces hold orchestrators; the item is for a workspace with none.
  const holdsOrchestrators =
    orchestratorsEnabled && machine !== null && (activeId === null || relayOrigin !== undefined);
  const mainNow = useOrchestrators((state) =>
    holdsOrchestrators
      ? state.byRelay[
          relayKey({ environmentId: machine, relayOrigin: relayOrigin ?? PERSONAL_ORIGIN })
        ]?.main
      : undefined,
  );
  const setupScope =
    holdsOrchestrators && !mainNow ? scopeOf(machine, relayOrigin ?? PERSONAL_ORIGIN) : null;
  const targets = [
    { id: null, name: "Personal" },
    ...workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name })),
  ];
  // A relay sends chat flags only with its chat section.
  const chatOffered = relayFeed.chatFlags?.includes("channels") === true;
  const chat = (value: string, title: string, href: string, icon: ReactNode) => ({
    kind: "action" as const,
    value,
    title,
    searchTerms: ["chat", "chats", "channel", "channels", "dm", "direct message"],
    icon,
    run: async () => {
      await paletteGone();
      await navigate({ href });
    },
  });
  const chats: CommandPaletteActionItem[] =
    activeId && relayOrigin && chatOffered && featureOn("teamChat")
      ? [
          chat(
            "action:open-chats",
            "Open chats",
            chatsHref(),
            <MessagesSquareIcon className={ITEM_ICON_CLASS} />,
          ),
          chat(
            "action:create-channel",
            "Create channel…",
            chatsHref("joined", "channel"),
            <HashIcon className={ITEM_ICON_CLASS} />,
          ),
          ...(relayFeed.chatFlags?.includes("dms")
            ? [
                chat(
                  "action:start-dm",
                  "Start DM…",
                  chatsHref("dms", "dm"),
                  <MessageSquareIcon className={ITEM_ICON_CLASS} />,
                ),
              ]
            : []),
        ]
      : [];
  const search: CommandPaletteActionItem[] =
    searchAvailable && featureOn("companySearch")
      ? [
          {
            kind: "action",
            value: "action:search-company",
            searchTerms: ["search", "find", "company", "tasks", "board", "map", "feed"],
            title: "Search the company…",
            icon: <SearchIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              await paletteGone();
              openCompanySearch();
            },
          },
        ]
      : [];
  return [
    ...(featureOn("portsPanel") && showPorts ? [showPorts] : []),
    ...search,
    ...chats,
    ...(setupScope
      ? [
          {
            kind: "action" as const,
            value: "action:set-up-orchestrator",
            title: "Set up orchestrator…",
            searchTerms: ["orchestrator", "main", "set up", "coordinator"],
            icon: <UsersIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              await paletteGone();
              openSetupFor(setupScope);
            },
          },
        ]
      : []),
    ...(pauseEnabled && (activeId === null || relayOrigin) && machine && pause && pauseAvailable
      ? [
          {
            kind: "action" as const,
            value: "action:pause-everything",
            title: isPaused ? "Resume automatic work" : "Pause everything",
            searchTerms: ["pause", "stop", "new work", "resume"],
            icon: <PauseIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              const opener = getCommandPaletteOpener();
              await paletteGone();
              await changePause(
                machine,
                localResume
                  ? { kind: "resumeLocal" }
                  : {
                      kind: isPaused ? "resume" : "pause",
                      ...(relayOrigin && { relayOrigin }),
                    },
                {
                  refreshOrigin: relayOrigin ?? undefined,
                  ...(opener && { opener: () => opener }),
                },
              );
            },
          },
        ]
      : []),
    ...(orchestratorsEnabled &&
    featureOn("memory") &&
    machine &&
    relayOrigin &&
    !relayFeed.elsewhere?.memory
      ? [
          {
            kind: "action" as const,
            value: "action:review-my-workflow",
            title: "Review my workflow",
            searchTerms: ["review", "workflow", "agents", "retries"],
            icon: <ClipboardCheckIcon className={ITEM_ICON_CLASS} />,
            run: () =>
              reviewMyWorkflow({ environmentId: machine, relayOrigin }, (ref) =>
                navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
              ),
          },
        ]
      : []),
    {
      kind: "submenu",
      value: "action:switch-workspace",
      searchTerms: ["workspace", "switch", "personal", ...workspaces.map((entry) => entry.name)],
      title: "Switch workspace…",
      icon: <LayersIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <LayersIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "workspaces",
          label: "Workspaces",
          items: targets.map((target): CommandPaletteActionItem => ({
            kind: "action",
            value: `workspace:${target.id ?? "personal"}`,
            searchTerms: [target.name],
            title: target.name,
            icon: <LayersIcon className={ITEM_ICON_CLASS} />,
            checked: target.id === activeId,
            run: async () => setActiveWorkspace(target.id),
          })),
        },
      ],
    },
    {
      kind: "action",
      value: "action:toggle-tabs-bar",
      searchTerms: ["tabs", "tab bar", "open tabs", tabsHidden ? "show" : "hide"],
      title: tabsHidden ? "Show tabs bar" : "Hide tabs bar",
      icon: <PanelTopIcon className={ITEM_ICON_CLASS} />,
      run: async () => setTabsHidden(!tabsHidden),
    },
    {
      kind: "action",
      value: "action:new-workspace",
      searchTerms: ["workspace", "new", "create", "projects"],
      title: "New workspace…",
      icon: <PlusIcon className={ITEM_ICON_CLASS} />,
      run: async () => openWorkspaceDialog({ kind: "create" }),
    },
  ];
}

/** The project rows with the shortcut numbers the root search copies, then the No project rows. */
export function useProjectRows(
  items: ReadonlyArray<CommandPaletteActionItem>,
  numbered: ReadonlyMap<string, CommandPaletteActionItem>,
) {
  return useNoProjectRows(items.map((item) => numbered.get(item.value) ?? item));
}
export { machineSwitch } from "./newThreadPickerGrouping";

import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../state/session";
// Banneret Hub: the company rows above the thread list (Today, Needs you with its count, the Board,
// the Map, the Feed, the Team and Personas), shown only for an Enterprise workspace this machine has joined, and only for sections the
// relay offers. Board, Map and Feed open with the filters last set on them in this window.
import { useActiveWorkspaceId, useFeature, useFeaturePages } from "./featuresStore";
import { useHeldCallCount } from "./CallApprovals";
import { ChannelRows } from "./chat/ChannelRows";
import { ScrollArea } from "../components/ui/scroll-area";
import { useEffect } from "react";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { useOpenNeedsInOrchestrator } from "./orchestratorSurface/openNeeds";
import { relayKey, useEnrolmentStore } from "./enrolmentStore";
import { selectOrchestrator } from "./orchestratorStore";
import { MainOrchestratorRow } from "./MainOrchestratorRow";
import { PersonalRows } from "./PersonalRows";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  BotIcon,
  ServerIcon,
  InboxIcon,
  MapIcon,
  SquareKanbanIcon,
  SunIcon,
  UsersIcon,
} from "lucide-react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../components/ui/sidebar";
import { restoredSearch } from "./filterMemory";
import { needsCountLabel, offersSection, withHeldCalls } from "./relayFeed.logic";
import { offersPoolManagement, useEnterpriseFeed } from "./useEnterpriseFeed";
import { personaAbilities } from "./personas/personas.logic";

import { OutsideWorkspace } from "./OutsideWorkspace";
import { OwnedElsewhere } from "./OwnedElsewhere";

export function EnterpriseSidebarRows() {
  return (
    <>
      <OutsideWorkspace />
      <CompanyRows />
      <PersonalRows />
      <HeldCallsRow />
    </>
  );
}

function NeedsYouItem(props: { active: boolean; count: string | null; onClick: () => void }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={props.active} onClick={props.onClick}>
        <InboxIcon />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate">Needs you</span>
          {props.count === null || props.count === "0" ? null : (
            <span
              data-testid="needs-count"
              className="ml-auto rounded-full bg-primary/10 px-1.5 text-primary text-xs tabular-nums"
            >
              {props.count}
            </span>
          )}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Held calls stay reachable where the company row is missing: Personal, Solo, or no Needs you offered. */
function HeldCallsRow() {
  const enterprise = useEnterpriseFeed();
  const held = useHeldCallCount();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const showsPage = useFeaturePages();
  const workspaceId = useActiveWorkspaceId();
  const primary = usePrimaryEnvironmentId();
  const openNeeds = useOpenNeedsInOrchestrator(
    enterprise?.target ??
      (workspaceId !== null || primary === null
        ? null
        : { environmentId: primary, relayOrigin: "" }),
  );
  if (
    held === 0 ||
    (enterprise && offersSection(enterprise.feed, "needs")) ||
    !showsPage("/needs", workspaceId)
  )
    return null;
  return (
    <SidebarGroup>
      <SidebarMenu aria-label="Held calls">
        <NeedsYouItem
          active={pathname === "/needs"}
          count={String(held)}
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            if (openNeeds) openNeeds();
            else void navigate({ to: "/needs" });
          }}
        />
      </SidebarMenu>
    </SidebarGroup>
  );
}
function CompanyRows() {
  const enterprise = useEnterpriseFeed();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const environmentId = enterprise?.environmentId;
  const canManagePool = useEnvironmentScope(environmentId ?? null, AuthEnvironmentMaintainScope);
  const relayOrigin = enterprise?.target.relayOrigin;
  const showOrchestrators = useFeature(
    environmentId,
    enterprise?.workspace.id ?? null,
    "orchestrators",
  );
  const connected = useConnectedEnvironmentIds();
  const views = useEnrolmentStore((state) => state.views);
  const held = useHeldCallCount();
  const openNeeds = useOpenNeedsInOrchestrator(enterprise?.target ?? null);
  const login = enterprise?.enrolment.me?.login.toLowerCase();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the designation from the selected company's machine
  useEffect(() => {
    if (!showOrchestrators || !login || !relayOrigin) return;
    for (const id of connected) {
      if (
        views[id]?.some(
          (view) =>
            view.state === "configured" &&
            view.relayOrigin === relayOrigin &&
            view.me?.login.toLowerCase() === login,
        )
      )
        void selectOrchestrator({ environmentId: id, relayOrigin }, { relayOrigin, action: "get" });
    }
  }, [connected, views, login, relayOrigin, showOrchestrators]);
  if (enterprise === null) return null;
  const { feed, workspace } = enterprise;
  const showToday = offersSection(feed, "today");
  const showNeeds = offersSection(feed, "needs");
  const showBoard = offersSection(feed, "board");
  const showMap = offersSection(feed, "map");
  const showFeed = offersSection(feed, "feed");
  const showTeam = offersSection(feed, "team");
  const showPersonas = personaAbilities(feed.personas) !== null;

  const go = (
    to:
      | "/today"
      | "/needs"
      | "/board"
      | "/map"
      | "/feed"
      | "/team"
      | "/personas"
      | "/pool"
      | "/offer-machine",
  ) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to,
      search: restoredSearch(workspace.id, to, feed.board?.value ?? null),
    } as never);
  };
  const relayCount = needsCountLabel({
    needsCount: feed.needsCount,
    loaded: feed.needs?.length ?? null,
    more: feed.needsNextCursor !== null,
  });
  const count = withHeldCalls(relayCount, held);
  return (
    // It gives up height only through the pinned chats, which scroll (chat.css). On a window too
    // short for the pins' two rows the group itself scrolls, and its fade says so.
    <ScrollArea
      scrollFade
      scrollFadePadding={false}
      hideScrollbars
      data-banneret-company
      className="h-auto flex-[0_1_auto] [&>[data-slot=scroll-area-viewport]]:[--fade-size:2rem]"
    >
      <SidebarGroup className="max-h-full">
        <SidebarMenu aria-label={workspace.name} className="shrink-0">
          {showOrchestrators && enterprise.enrolment.me?.admission !== "outside" && (
            <MainOrchestratorRow target={enterprise.target} />
          )}
          {showToday ? (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/today"} onClick={() => go("/today")}>
                <SunIcon />
                <span>Today</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {showNeeds ? (
            <NeedsYouItem
              active={pathname === "/needs"}
              count={count}
              onClick={() => {
                if (!openNeeds) return go("/needs");
                if (isMobile) setOpenMobile(false);
                openNeeds();
              }}
            />
          ) : null}
          {showBoard ? (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/board"} onClick={() => go("/board")}>
                <SquareKanbanIcon />
                <span>Board</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {showMap ? (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/map"} onClick={() => go("/map")}>
                <MapIcon />
                <span>Map</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {showFeed ? (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/feed"} onClick={() => go("/feed")}>
                <ActivityIcon />
                <span>Feed</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {feed.sections.includes("pool") && (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/pool"} onClick={() => go("/pool")}>
                <ServerIcon />
                <span>Pool</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {canManagePool && offersPoolManagement(enterprise) && (
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={pathname === "/offer-machine"}
                onClick={() => go("/offer-machine")}
              >
                <ServerIcon />
                <span>Offer a machine</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {showTeam ? (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/team"} onClick={() => go("/team")}>
                <UsersIcon />
                <span>Team</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {showPersonas ? (
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={pathname === "/personas"}
                onClick={() => go("/personas")}
              >
                <BotIcon />
                <span>Personas</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
        <OwnedElsewhere capabilities={["tasks", "chat"]} className="mx-2 mt-1 shrink-0" />
        {feed.sectionsKnown && feed.sections.includes("chat") && (
          <ChannelRows
            key={relayKey(enterprise.target)}
            enterprise={enterprise}
            onOpen={() => {
              if (isMobile) setOpenMobile(false);
            }}
          />
        )}
      </SidebarGroup>
    </ScrollArea>
  );
}

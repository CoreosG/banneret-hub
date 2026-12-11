import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../state/session";
// Banneret Hub: the company rows above the thread list (Today, Needs you with its count, the Board,
// the Map, the Feed, the Team and Personas), shown only for an Enterprise workspace this machine has joined, and only for sections the
// relay offers. Board, Map and Feed open with the filters last set on them in this window.
// CompanyGroup draws them, with the chats, under one collapsible header.
import { useActiveWorkspaceId, useFeature, useFeaturePages } from "./featuresStore";
import { useHeldCallCount } from "./CallApprovals";
import { useWorkflowQuestionNeeds } from "./WorkflowQuestionNeeds";
import { CompanyGroup, CompanyLinkItem, type CompanyPage } from "./CompanyGroup";
import { ScrollArea } from "../components/ui/scroll-area";
import { useEffect } from "react";
import { useConnectedEnvironmentIds } from "../state/environments";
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

import { SidebarGroup, SidebarMenu, useSidebar } from "../components/ui/sidebar";
import { restoredSearch } from "./filterMemory";
import { offersSection } from "./relayFeed.logic";
import { needsFigure } from "./today.logic";
import { offersPoolManagement, useEnterpriseFeed } from "./useEnterpriseFeed";
import { personaAbilities } from "./personas/personas.logic";

import { OrphanSubagentsRow } from "./OrphanSubagentsRow";
import { OutsideWorkspace } from "./OutsideWorkspace";

export function EnterpriseSidebarRows() {
  return (
    <>
      <OutsideWorkspace />
      <CompanyRows />
      <PersonalRows />
      <HeldCallsRow />
      <OrphanSubagentsRow />
    </>
  );
}

/**
 * Held calls stay reachable where the company row is missing: Personal, Solo, or no Needs you offered.
 * So do a company's workflow questions; other workspaces have none here.
 */
function HeldCallsRow() {
  const enterprise = useEnterpriseFeed();
  const held = useHeldCallCount();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const showsPage = useFeaturePages();
  const workspaceId = useActiveWorkspaceId();
  const waiting = held + useWorkflowQuestionNeeds(workspaceId).length;
  if (
    waiting === 0 ||
    (enterprise && offersSection(enterprise.feed, "needs")) ||
    !showsPage("/needs", workspaceId)
  )
    return null;
  return (
    <SidebarGroup>
      <SidebarMenu aria-label="Held calls">
        <CompanyLinkItem
          Icon={InboxIcon}
          label="Needs you"
          active={pathname === "/needs"}
          count={needsFigure(null, waiting)}
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            void navigate({ to: "/needs" });
          }}
        />
      </SidebarMenu>
    </SidebarGroup>
  );
}
function CompanyRows() {
  const enterprise = useEnterpriseFeed();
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
  const workflowQuestions = useWorkflowQuestionNeeds(enterprise?.workspace.id ?? null);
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
  const closeSheet = () => {
    if (isMobile) setOpenMobile(false);
  };
  const go = (to: CompanyPage) => {
    closeSheet();
    void navigate({
      to,
      search: restoredSearch(workspace.id, to, feed.board?.value ?? null),
    } as never);
  };
  const links = [
    offersSection(feed, "today") && { to: "/today" as const, label: "Today", Icon: SunIcon },
    offersSection(feed, "needs") && {
      to: "/needs" as const,
      label: "Needs you",
      Icon: InboxIcon,
      count: needsFigure(feed, held + workflowQuestions.length),
    },
    offersSection(feed, "board") && {
      to: "/board" as const,
      label: "Board",
      Icon: SquareKanbanIcon,
    },
    offersSection(feed, "map") && { to: "/map" as const, label: "Map", Icon: MapIcon },
    offersSection(feed, "feed") && { to: "/feed" as const, label: "Feed", Icon: ActivityIcon },
    feed.sections.includes("pool") && { to: "/pool" as const, label: "Pool", Icon: ServerIcon },
    canManagePool &&
      offersPoolManagement(enterprise) && {
        to: "/offer-machine" as const,
        label: "Offer a machine",
        Icon: ServerIcon,
      },
    offersSection(feed, "team") && { to: "/team" as const, label: "Team", Icon: UsersIcon },
    personaAbilities(feed.personas) !== null && {
      to: "/personas" as const,
      label: "Personas",
      Icon: BotIcon,
    },
  ];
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
        <CompanyGroup
          key={relayKey(enterprise.target)}
          enterprise={enterprise}
          orchestrator={
            showOrchestrators &&
            enterprise.enrolment.me?.admission !== "outside" && (
              <MainOrchestratorRow target={enterprise.target} />
            )
          }
          links={links.filter((link) => link !== false)}
          onNavigate={go}
          onOpen={closeSheet}
        />
      </SidebarGroup>
    </ScrollArea>
  );
}

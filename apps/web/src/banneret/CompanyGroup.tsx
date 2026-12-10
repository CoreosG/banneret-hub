// Banneret Hub: the sidebar's collapsible "Company" group: the company's pages, All chats and the
// pinned chats. The orchestrator row stays above its header. Closed, the header carries one mark.
import { useLocation } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { ChannelRows, useSidebarChats } from "./chat/ChannelRows";
import { headerMark, listsRow, waitingFigure, type HeaderMark } from "./companyGroup.logic";
import { useCompanyGroupCollapsed, useKeepNewItemsVisible } from "./companyGroupStore";
import { OwnedElsewhere } from "./OwnedElsewhere";
import { NeedsCount, UnreadDot } from "./sidebarMarks";
import type { EnterpriseFeed } from "./useEnterpriseFeed";

export type CompanyPage =
  | "/today"
  | "/needs"
  | "/board"
  | "/map"
  | "/feed"
  | "/pool"
  | "/offer-machine"
  | "/team"
  | "/personas";

interface CompanyLink {
  readonly to: CompanyPage;
  readonly label: string;
  readonly Icon: LucideIcon;
  /** How many things wait on the person there. Only Needs you counts any. */
  readonly count?: string | null;
}

export function CompanyLinkItem({
  label,
  Icon,
  count = null,
  active,
  onClick,
}: Omit<CompanyLink, "to"> & { active: boolean; onClick: () => void }) {
  const waiting = waitingFigure(count);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} onClick={onClick}>
        <Icon />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate">{label}</span>
          {waiting !== null && (
            <span className="ml-auto flex">
              <NeedsCount count={waiting} testId="needs-count" />
            </span>
          )}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function headerAccessory(mark: HeaderMark): ReactNode {
  if (mark === null) return null;
  if (mark === "unread") return <UnreadDot label="Unread chat" />;
  return (
    <span className="flex shrink-0">
      <NeedsCount count={mark.needs} testId="company-needs-count" />
      <span className="sr-only">waiting on you</span>
    </span>
  );
}

export function CompanyGroup({
  enterprise,
  orchestrator,
  links,
  onNavigate,
  onOpen,
}: {
  enterprise: EnterpriseFeed;
  orchestrator: ReactNode;
  links: ReadonlyArray<CompanyLink>;
  onNavigate: (to: CompanyPage) => void;
  onOpen: () => void;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const [collapsed, toggle] = useCompanyGroupCollapsed(enterprise.workspace.id);
  const [keepNew] = useKeepNewItemsVisible();
  const group = { collapsed, keepNew };
  const offersChat = enterprise.feed.sectionsKnown && enterprise.feed.sections.includes("chat");
  const chats = useSidebarChats(enterprise, offersChat);
  const mark = headerMark(group, {
    needs: links.find((link) => link.to === "/needs")?.count ?? null,
    unreadChat: chats.hasUnread,
  });
  return (
    <>
      <SidebarMenu aria-label={enterprise.workspace.name} className="shrink-0">
        {orchestrator}
        <SidebarMenuItem>
          <div className="rounded-md hover:bg-sidebar-row-hover">
            <CollapsibleSectionHeader
              data-testid="company-group-toggle"
              expanded={!collapsed}
              onClick={toggle}
              accessory={headerAccessory(mark)}
            >
              Company
            </CollapsibleSectionHeader>
          </div>
        </SidebarMenuItem>
        {links.map(({ to, ...link }) => {
          const active = pathname === to;
          const marked = waitingFigure(link.count ?? null) !== null;
          return listsRow(group, { active, marked }) ? (
            <CompanyLinkItem key={to} {...link} active={active} onClick={() => onNavigate(to)} />
          ) : null;
        })}
      </SidebarMenu>
      <OwnedElsewhere capabilities={["tasks", "chat"]} className="mx-2 mt-1 shrink-0" />
      {offersChat && (
        <ChannelRows enterprise={enterprise} chats={chats} group={group} onOpen={onOpen} />
      )}
    </>
  );
}

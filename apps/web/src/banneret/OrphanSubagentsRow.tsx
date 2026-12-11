// Banneret Hub: the one row for subagents whose parent thread cannot be listed and that need the
// person. One opens straight away; several are picked from a menu.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";

import { SidebarGroup, SidebarMenu, useSidebar } from "../components/ui/sidebar";
import { readLocalApi } from "../localApi";
import { useDelegatedUnderParent, useQuietThreadShells } from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";
import { CompanyLinkItem } from "./CompanyGroup";
import { orphansNeedingPerson } from "./sidebarOrphans";
import { useStuckSubagentCounts } from "./stuckSubagents";
import { useWorkspaceScopedThreads } from "./useWorkspaceScopedThreads";

export function OrphanSubagentsRow() {
  const orphans = orphansNeedingPerson(
    useWorkspaceScopedThreads(useQuietThreadShells()),
    useDelegatedUnderParent(),
    useStuckSubagentCounts(),
  );
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  if (orphans.length === 0) return null;
  const open = (thread: (typeof orphans)[number]) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };
  const pick = async () => {
    const [only] = orphans;
    const api = readLocalApi();
    if (orphans.length === 1 || !api) {
      if (only) open(only);
      return;
    }
    const picked = await api.contextMenu.show(
      orphans.map((thread, index) => ({ id: String(index), label: thread.title })),
    );
    const thread = picked === null ? undefined : orphans[Number(picked)];
    if (thread) open(thread);
  };
  return (
    <SidebarGroup>
      <SidebarMenu aria-label="Subagents that need you">
        <CompanyLinkItem
          Icon={InboxIcon}
          label="Needs you (subagents)"
          active={false}
          count={String(orphans.length)}
          onClick={() => void pick()}
        />
      </SidebarMenu>
    </SidebarGroup>
  );
}

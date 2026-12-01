// Banneret Hub: below 768 px the sidebar is a sheet and the tabs bar is not drawn, so the workspace
// switcher sits in the page header, beside the sidebar toggle it shares the top-left corner with.
import { useMobileSidebarSheetMounted, useSidebar } from "../../components/ui/sidebar";
import { WorkspaceSwitcher } from "../WorkspaceSwitcher";

export function NarrowSwitcher() {
  const { isMobile } = useSidebar();
  const sheetOpen = useMobileSidebarSheetMounted();
  // Wider windows have the sidebar's. The open sheet carries its own; two would answer to one name.
  if (!isMobile || sheetOpen) return null;
  return (
    <div
      data-banneret-narrow-switcher=""
      className="pointer-events-none fixed top-[var(--workspace-controls-top)] left-[calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size)+0.25rem)] z-50 flex h-[var(--workspace-topbar-height)] items-center"
    >
      <WorkspaceSwitcher narrow homeLabel="Home" onBackdrop={false} />
    </div>
  );
}

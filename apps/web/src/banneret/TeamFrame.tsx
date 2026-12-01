import type { ReactNode } from "react";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";

/**
 * The page fills the window. `aside` (the person panel) sits beside all of it, the breadcrumb bar
 * included; the panel and the list scroll inside themselves.
 */
export function TeamFrame(props: {
  readonly company?: string;
  readonly children: ReactNode;
  readonly aside?: ReactNode;
}) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <WorkspacePageHeader electron={isElectron} className="border-b">
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              {props.company === undefined ? null : (
                <>
                  <span className="truncate text-muted-foreground">{props.company}</span>
                  <span aria-hidden className="text-muted-foreground">
                    /
                  </span>
                </>
              )}
              <span className="font-medium">Team</span>
            </span>
          </WorkspacePageHeader>
          <div className="flex min-h-0 flex-1 flex-col px-6 pt-6 pb-8 max-sm:px-3 max-sm:pt-3 max-sm:pb-4">
            {props.children}
          </div>
        </div>
        {props.aside}
      </div>
    </SidebarInset>
  );
}

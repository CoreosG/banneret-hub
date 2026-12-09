import type { ComponentProps } from "react";
import { AppSidebarLayout as Layout } from "../components/AppSidebarLayout";
import { isElectron } from "../env";
import { InitialDesktopWorkspaceView } from "./InitialDesktopWorkspaceView";
import { WorkspaceBrandEnabled } from "./sidebarBrand";
import { TabsFrame } from "./tabs/TabsFrame";

export function AppSidebarLayout({ children, ...props }: ComponentProps<typeof Layout>) {
  return (
    <WorkspaceBrandEnabled value>
      <Layout {...props}>
        <TabsFrame>
          {isElectron ? (
            <InitialDesktopWorkspaceView>{children}</InitialDesktopWorkspaceView>
          ) : (
            children
          )}
        </TabsFrame>
      </Layout>
    </WorkspaceBrandEnabled>
  );
}
export { BanneretDialogs } from "./BanneretDialogs";

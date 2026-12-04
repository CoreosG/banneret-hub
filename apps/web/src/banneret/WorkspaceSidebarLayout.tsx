import type { ComponentProps } from "react";
import { AppSidebarLayout as Layout } from "../components/AppSidebarLayout";
import { WorkspaceBrandEnabled } from "./sidebarBrand";
import { TabsFrame } from "./tabs/TabsFrame";

export function AppSidebarLayout({ children, ...props }: ComponentProps<typeof Layout>) {
  return (
    <WorkspaceBrandEnabled value>
      <Layout {...props}>
        <TabsFrame>{children}</TabsFrame>
      </Layout>
    </WorkspaceBrandEnabled>
  );
}
export { BanneretDialogs } from "./BanneretDialogs";

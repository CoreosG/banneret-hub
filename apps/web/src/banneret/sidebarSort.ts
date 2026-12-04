// Banneret Hub: upstream's sidebar project sort, keeping the No project groups together and this
// machine's first. useSidebarProjectGroups takes both of its Sidebar.logic imports from here.
import { sortSidebarV2ProjectGroups as sortUpstream } from "../components/Sidebar.logic";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { orderNoProjectGroups } from "./sidebarProjectSnapshots";

export { orderItemsByPreferredIds } from "../components/Sidebar.logic";

type Rest = Parameters<typeof sortUpstream> extends [unknown, ...infer R] ? R : never;

export const sortSidebarV2ProjectGroups = (
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  ...rest: Rest
) => orderNoProjectGroups(sortUpstream(groups, ...rest));

// Banneret Hub: what the command palette's project lists read. They follow the active workspace like
// the sidebar, and count every scratch root as No project.
export {
  buildPaletteProjectSnapshots as buildSidebarProjectSnapshots,
  useScope,
} from "./sidebarProjectSnapshots";

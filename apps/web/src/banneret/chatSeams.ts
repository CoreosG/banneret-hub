import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRightPanelStore } from "../rightPanelStore";

export { ChatHeader } from "./chat/ThreadHeader";
export { linkOriginLabel } from "./linkOriginLabel";

export const openThreadPorts = (ref: ScopedThreadRef | null) => ({
  onAddPorts: () => ref && useRightPanelStore.getState().open(ref, "ports"),
});

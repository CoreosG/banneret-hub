// Banneret Hub: the Company group's two choices, saved on this device.
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../hooks/useLocalStorage";

const CollapsedWorkspaces = Schema.Array(Schema.String);
const NONE_COLLAPSED: typeof CollapsedWorkspaces.Type = [];

/** Each workspace remembers its own group. It starts open. */
export function useCompanyGroupCollapsed(workspaceId: string) {
  const [ids, setIds] = useLocalStorage(
    "banneret:collapsed-company-groups",
    NONE_COLLAPSED,
    CollapsedWorkspaces,
  );
  const toggle = () =>
    setIds((current) =>
      current.includes(workspaceId)
        ? current.filter((id) => id !== workspaceId)
        : [...current, workspaceId],
    );
  return [ids.includes(workspaceId), toggle] as const;
}

export function useKeepNewItemsVisible() {
  return useLocalStorage("banneret:keep-new-items-visible", false, Schema.Boolean);
}

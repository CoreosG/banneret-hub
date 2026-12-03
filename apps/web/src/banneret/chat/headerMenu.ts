import type { ContextMenuItem } from "@t3tools/contracts";
import { createContext, useContext } from "react";
import { withBanneretItems } from "../threadMenu";

type HeaderAction = ContextMenuItem & { activate: () => void };
export const HeaderActions = createContext<readonly HeaderAction[]>([]);

export function useBanneretThreadMenu(): typeof withBanneretItems {
  const header = useContext(HeaderActions);
  return (ref, items, run) => {
    const menu = withBanneretItems(ref, items, run);
    if (!header.length) return menu;
    return {
      items: [
        ...menu.items,
        ...header.map(({ activate: _, ...item }) => item),
      ] as typeof menu.items,
      run: async (id) => {
        const action = header.find((item) => item.id === id);
        if (!action) await menu.run(id);
        else if (!action.disabled) action.activate();
      },
    };
  };
}

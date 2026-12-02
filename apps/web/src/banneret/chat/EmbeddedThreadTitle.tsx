import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useContext } from "react";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { HeaderActions } from "./headerMenu";

export function EmbeddedThreadTitleButton({ title }: { title: string }) {
  const actions = useContext(HeaderActions);
  const openMenu = async (position: { x: number; y: number }, source: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api) return;
    const items = actions.map(({ activate: _, ...item }, index) =>
      index === 0 ? { ...item, separatorBefore: false } : item,
    );
    const clicked = await settlePromise(() => api.contextMenu.show(items, position, source));
    if (clicked._tag !== "Success") return;
    const action = actions.find(({ id }) => id === clicked.value);
    if (action && !action.disabled) action.activate();
  };
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 rounded-sm text-left text-xs font-medium focus-visible:outline-ring [-webkit-app-region:no-drag]"
          aria-label={`Thread actions for ${title}`}
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            void openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
          }}
          onKeyDown={openContextMenuFromKeyboard}
          onContextMenu={(event) => {
            event.preventDefault();
            void openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
          }}
        />
      }
      label={title}
    >
      <span className="truncate" dir="auto">
        {title}
      </span>
      <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
    </SharedTooltipTrigger>
  );
}

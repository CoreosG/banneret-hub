// Banneret Hub: what the chats bar and the workspaces bar share: the strip, its options menu, a
// tab's look and its arrow keys. Where tabs can be reordered, drag does it with pointer events
// (dnd-kit), since HTML5 drag events miss the desktop window's drag region on Windows.
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import { EllipsisIcon } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { TabOverflowButton, useTabOverflow } from "./TabOverflow";
import { setTabsHidden } from "./tabsStore";
import { splitTabTitle } from "./tabTitle.logic";

const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];

/** A full-height text tab; the active one is underlined on the bar's edge. */
export const tabClassName = (tab: {
  active: boolean;
  offline: boolean;
  dragging: boolean;
  preview?: boolean;
  /** Something here waits on you or is unread, so the name stands out. */
  marked?: boolean;
  /** False for a tab with no button at its end, which then pads both sides alike. */
  closable?: boolean;
}) =>
  cn(
    "group/tab relative isolate flex h-full max-w-52 min-w-0 shrink-0 scroll-mr-12 cursor-default select-none items-center gap-1.5 ps-3 pe-2 font-medium -outline-offset-2 [-webkit-app-region:no-drag]",
    // The hover fill, inset from the bar's edges.
    "before:absolute before:inset-x-0.5 before:inset-y-[max(0.25rem,calc(50%-1rem))] before:-z-10 before:rounded-lg",
    tab.closable === false && "pe-3",
    tab.active
      ? "font-semibold text-foreground after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-t-sm after:bg-foreground"
      : "text-muted-foreground hover:text-foreground hover:before:bg-foreground/9",
    tab.marked && "text-foreground",
    tab.preview && "italic",
    tab.offline && "opacity-50",
    tab.dragging && "z-10 before:bg-foreground/9",
  );

export const TAB_BUTTON_CLASS_NAME =
  "flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-muted";

/**
 * A tab's name. It is cut at the end, or in the middle when another tab of the bar starts the same
 * way. The text stays whole either way; give the tab itself the name for assistive technology.
 */
export function TabTitle({ title, titles }: { title: string; titles: ReadonlyArray<string> }) {
  const split = splitTabTitle(title, titles);
  if (split === null) return <span className="min-w-0 truncate">{title}</span>;
  return (
    <span className="flex min-w-0">
      <span data-tab-head="" className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
        {split.head}
      </span>
      {/* The head gives way first. A tail too long for the tab still leaves it a few characters. */}
      <span
        data-tab-tail=""
        className="max-w-[calc(100%-4ch)] shrink-0 overflow-hidden text-ellipsis whitespace-pre"
      >
        {split.tail}
      </span>
    </span>
  );
}

/** Left and right arrows move focus along the strip. */
export function moveTabFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const items = [
    ...event.currentTarget
      .closest('[role="tablist"]')!
      .querySelectorAll<HTMLElement>('[role="tab"]'),
  ];
  const step = event.key === "ArrowLeft" ? -1 : 1;
  items[items.indexOf(event.currentTarget) + step]?.focus();
}

/** Keeps the active tab, and so its close button, inside a bar that scrolls sideways. */
export function useKeepTabInView(item: RefObject<HTMLElement | null>, active: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the bar to its active tab
  useEffect(() => {
    const tab = item.current;
    const list = tab?.closest('[role="tablist"]');
    if (!active || !tab || !list) return;
    // Reports once on observe, then whenever the tab or the bar changes width.
    return observeResize([tab, list], () =>
      tab.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  }, [active, item]);
}

interface TabReorder {
  readonly ids: ReadonlyArray<string>;
  /** `id` was dropped before `beforeId`, or at the end for null. */
  readonly onMove: (id: string, beforeId: string | null) => void;
}

/** Lets the tabs inside be dragged into another order; each is a dnd-kit sortable. */
function SortableTabs({ ids, onMove, children }: TabReorder & { children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    // Dropped on a tab to its right: it lands after that tab; to its left: before it.
    onMove(String(active.id), from < to ? (ids[to + 1] ?? null) : ids[to]!);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={[...ids]} strategy={horizontalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

export function TabStrip(props: {
  label: string;
  /** Absent for tabs with a fixed order. */
  reorder?: TabReorder;
  /** The tab menu. Outside the tabs, so its clicks never bubble into one. */
  menu?: ReactNode;
  children: ReactNode;
}) {
  const { reorder } = props;
  const listRef = useRef<HTMLDivElement | null>(null);
  const overflowRef = useRef<HTMLButtonElement | null>(null);
  const overflow = useTabOverflow(listRef, overflowRef);
  return (
    <>
      <div
        ref={listRef}
        role="tablist"
        aria-label={props.label}
        className={cn(
          "flex h-full min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none]",
          overflow.fade &&
            "[mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]",
        )}
      >
        {reorder === undefined ? (
          props.children
        ) : (
          <SortableTabs {...reorder}>{props.children}</SortableTabs>
        )}
      </div>
      {overflow.overflowing ? (
        <TabOverflowButton ref={overflowRef} strip={listRef} overflow={overflow} />
      ) : null}
      {props.menu}
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              aria-label="Tabs bar options"
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end" sideOffset={6}>
          <MenuItem onClick={() => setTabsHidden(true)}>Hide tabs bar</MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
}

// Banneret Hub: when a tabs bar scrolls, a button at its right edge carries the strongest mark among
// the tabs out of view and scrolls to that tab.
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { observeResize } from "../../lib/observeResize";
import { TabMark } from "./TabMark";
import { type OffscreenTab, summarizeOverflow, type TabMarkKind } from "./tabSignals.logic";

interface TabOverflow {
  /** The tabs don't fit, so the button is shown. */
  readonly overflowing: boolean;
  /** Some are past the right edge, which then fades. */
  readonly fade: boolean;
  readonly mark: TabMarkKind | null;
  readonly needs: number;
  readonly targetIndex: number | null;
  readonly side: "left" | "right";
}

const FITS: TabOverflow = {
  overflowing: false,
  fade: false,
  mark: null,
  needs: 0,
  targetIndex: null,
  side: "right",
};

function measure(strip: HTMLElement, buttonRoom: number): TabOverflow {
  // The button's own width counts as room, so that showing it cannot be what keeps it shown.
  if (strip.scrollWidth <= strip.clientWidth + buttonRoom + 1) return FITS;
  const view = strip.getBoundingClientRect();
  const offscreen = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')].flatMap(
    (tab, index): OffscreenTab[] => {
      const { left, right } = tab.getBoundingClientRect();
      const side = right > view.right + 1 ? "right" : left < view.left - 1 ? "left" : null;
      if (side === null) return [];
      const mark = (tab.dataset.tabMark as TabMarkKind | undefined) ?? null;
      return [{ index, side, mark, needs: Number(tab.dataset.tabNeeds ?? 0) }];
    },
  );
  const { mark, needs, target } = summarizeOverflow(offscreen);
  return {
    overflowing: true,
    fade: offscreen.some((tab) => tab.side === "right"),
    mark,
    needs,
    targetIndex: target?.index ?? null,
    side: target?.side ?? "right",
  };
}

export function useTabOverflow(
  strip: RefObject<HTMLElement | null>,
  button: RefObject<HTMLElement | null>,
) {
  const [overflow, setOverflow] = useState(FITS);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the scrolled strip's layout, which only the DOM knows
  useEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const update = () => {
      // 4px is the bar's gap beside the button.
      const next = measure(list, button.current ? button.current.offsetWidth + 4 : 0);
      setOverflow((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    list.addEventListener("scroll", update, { passive: true });
    const stopResize = observeResize([list], update);
    // Tabs opening, closing, renaming or changing their mark move what is in view.
    const mutations = new MutationObserver(update);
    mutations.observe(list, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["data-tab-mark", "data-tab-needs"],
    });
    return () => {
      list.removeEventListener("scroll", update);
      stopResize();
      mutations.disconnect();
    };
  }, [strip, button]);
  return overflow;
}

function label({ mark, needs, side }: TabOverflow) {
  const where = `More tabs to the ${side}`;
  if (mark === "needs") return `${where}, ${needs} waiting on you`;
  if (mark === "unread") return `${where}, unread`;
  return mark === "working" ? `${where}, agent working` : where;
}

export function TabOverflowButton(props: {
  ref: RefObject<HTMLButtonElement | null>;
  strip: RefObject<HTMLElement | null>;
  overflow: TabOverflow;
}) {
  const { overflow } = props;
  const Chevron = overflow.side === "left" ? ChevronLeftIcon : ChevronRightIcon;
  const text = label(overflow);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            ref={props.ref}
            type="button"
            aria-label={text}
            // A fixed width: a button that resized with its mark would resize the strip while it scrolls.
            className="flex h-7 w-12 shrink-0 items-center justify-center gap-1 rounded-lg bg-foreground/7 text-foreground [-webkit-app-region:no-drag]"
            onClick={() => {
              if (overflow.targetIndex === null) return;
              const tabs = props.strip.current?.querySelectorAll('[role="tab"]');
              tabs?.[overflow.targetIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
            }}
          />
        }
      >
        {overflow.mark !== null ? (
          <TabMark
            mark={overflow.mark}
            count={overflow.mark === "needs" ? overflow.needs : undefined}
          />
        ) : null}
        <Chevron className="size-3.5 shrink-0" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{text}</TooltipPopup>
    </Tooltip>
  );
}

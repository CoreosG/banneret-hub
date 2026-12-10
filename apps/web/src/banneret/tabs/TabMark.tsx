import type { TabMarkKind } from "./tabSignals.logic";

/** A tab's mark. `count` is how many wait on you; a single chat has none and shows "!". */
export function TabMark({ mark, count }: { mark: TabMarkKind; count?: number | undefined }) {
  if (mark === "needs") {
    return (
      <span
        aria-hidden
        className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-warning px-1 text-2xs font-bold not-italic leading-none text-black"
      >
        {count ?? "!"}
      </span>
    );
  }
  return mark === "unread" ? (
    <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-success" />
  ) : (
    <span
      aria-hidden
      className="size-[9px] shrink-0 rotate-45 rounded-full border-2 border-info-foreground border-r-transparent motion-safe:animate-status-pulse"
    />
  );
}

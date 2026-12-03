// Fork UI kit: a compact build plan item. Status icon, title, an optional note and number.
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { statusView } from "./status";
import { StatusIcon } from "./StatusPill";

/**
 * `onBoard` says the item has a task; without one it is dashed and muted. `onOpen` makes it a
 * button (by default only an item on the board is one). `why` is the tooltip, never printed. `note` is one short muted fact after the title
 * ("Blocked by Sign-in page"). `atWork` rings the status icon while an agent works on the item.
 */
export function MapItemCard(props: {
  readonly title: string;
  readonly status: string;
  readonly number?: number | string | undefined;
  readonly why?: string | undefined;
  readonly note?: string | undefined;
  readonly wrapNote?: boolean;
  readonly atWork?: boolean;
  readonly onBoard?: boolean;
  readonly onOpen?: (() => void) | undefined;
  readonly className?: string;
}) {
  const view = statusView(props.status);
  const onBoard = props.onBoard ?? props.onOpen !== undefined;
  const clickable = props.onOpen !== undefined;
  const className = cn(
    "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2 text-left text-xs",
    props.wrapNote ? "min-h-7.5 py-1.5" : "h-7.5",
    onBoard ? "bg-card" : "border-dashed text-muted-foreground",
    clickable &&
      "cursor-pointer outline-none hover:border-input hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    props.className,
  );
  const title = (
    <span
      className={cn(props.wrapNote ? "wrap-anywhere" : "truncate", view.struck && "line-through")}
    >
      {props.title}
    </span>
  );
  const note =
    props.note === undefined ? null : (
      <span
        data-slot="map-item-note"
        className={cn(
          "min-w-0 text-muted-foreground",
          props.wrapNote ? "wrap-anywhere" : "truncate",
        )}
      >
        {props.note}
      </span>
    );
  const content = (
    <>
      {props.atWork === true ? (
        <span
          data-slot="at-work"
          className="mx-0.5 inline-flex shrink-0 rounded-full ring-2 ring-primary ring-offset-1 ring-offset-card"
        >
          <StatusIcon status={props.status} />
        </span>
      ) : (
        <StatusIcon status={props.status} />
      )}
      {props.wrapNote ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          {title}
          {note}
        </span>
      ) : (
        <>
          {title}
          {note}
        </>
      )}
      {props.number === undefined ? null : (
        <span className="shrink-0 text-muted-foreground tabular-nums">#{props.number}</span>
      )}
      <span className="sr-only">
        {onBoard ? `, ${view.label}` : `, ${view.label}, not on the board yet`}
        {props.atWork === true ? ", agent at work" : null}
      </span>
    </>
  );
  const why = props.why?.trim() ?? "";
  const tip = onBoard ? why : why === "" ? "Not on the board yet" : `Not on the board yet. ${why}`;
  const shared = { className, "data-slot": "map-item", "data-status": props.status };
  if (tip === "") {
    return clickable ? (
      <button type="button" {...shared} onClick={props.onOpen}>
        {content}
      </button>
    ) : (
      <span {...shared}>{content}</span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          clickable ? (
            <button type="button" {...shared} onClick={props.onOpen} />
          ) : (
            <span {...shared} />
          )
        }
      >
        {content}
      </TooltipTrigger>
      <TooltipPopup>{tip}</TooltipPopup>
    </Tooltip>
  );
}

// Banneret Hub: one open item as an expandable card: a row with the question, one line of the briefing,
// where it came from and its age; open, the briefing the orchestrator keeps adding to, its lettered
// options with the recommended one marked, what it already did, links, a note of one's own, and the
// person's four actions. The same card shows in the Work tab and in the thread's Needs you strip.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { isClosed, type OpenItem, type OpenItemAction, type OpenItemSummary } from "./openItems";
import { safeLinkOut } from "../relayFeed.logic";
import { useNow } from "./useNow";
import { ago } from "./workModel";

const KIND_WORD = {
  answer: "Answer",
  approve: "Approve",
  decide: "Decide",
  report: "Report",
} as const;
const time = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** The card with the title of the thread that raised the item, read from this machine. */
export function SourcedOpenItemCard({
  environmentId,
  ...props
}: Omit<ComponentProps<typeof OpenItemCard>, "source"> & {
  readonly environmentId: EnvironmentId;
}) {
  const source = useThreadShell(scopeThreadRef(environmentId, props.item.thread))?.title;
  return <OpenItemCard {...props} source={source} />;
}

export function OpenItemCard(props: {
  readonly item: OpenItemSummary;
  /** The item read in full, once opened; the list carries no briefing. */
  readonly detail: OpenItem | undefined;
  readonly project?: string | undefined;
  /** The title of the thread it came from, where this machine has it. */
  readonly source?: string | undefined;
  /** Starts open, or open with the note field (the mockups draw these states). */
  readonly initially?: "open" | "note" | undefined;
  readonly onOpen: (item: OpenItemSummary) => Promise<void>;
  readonly act: (
    item: OpenItemSummary,
    action: OpenItemAction,
    extra?: { option?: string; text?: string },
  ) => Promise<void>;
}) {
  const { item, detail } = props;
  const [open, setOpen] = useState(props.initially !== undefined);
  const options = detail?.options ?? [];
  const recommended = options.find((option) => option.recommended)?.id;
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [noting, setNoting] = useState(props.initially === "note");
  const now = useNow();
  // A note is an answer of its own, so nothing is preselected beside it. An approval without a pick
  // takes the recommended option, so that one stays marked.
  const preset = noting && item.kind !== "approve" ? null : (recommended ?? options[0]?.id ?? null);
  const chosen = picked ?? preset;
  const closed = isClosed(item);
  // With no options to pick, an answer is written; an approval needs none.
  const needsText =
    detail !== undefined &&
    options.length === 0 &&
    item.kind !== "approve" &&
    item.kind !== "report";
  const canNote = detail !== undefined && !needsText && item.kind !== "report" && !closed;
  const writing = !closed && (needsText || (canNote && noting));
  const note = writing ? text.trim() : "";
  const option = needsText ? null : chosen;
  const reply =
    option === null && note === ""
      ? undefined
      : { ...(option !== null && { option }), ...(note !== "" && { text: note }) };
  const briefing = detail?.briefing ?? [];
  const done = briefing.flatMap((entry) => entry.done ?? []);
  const links = briefing.flatMap((entry) => entry.links ?? []);
  const fail = (cause: unknown) =>
    setError(
      cause instanceof Error && cause.message ? cause.message : "Could not send that. Try again.",
    );
  const run = (action: OpenItemAction, extra?: typeof reply) => {
    setError("");
    props.act(item, action, extra).catch(fail);
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    // Opening reads the item in full, which also marks it read.
    if (next && (!detail || item.updated)) props.onOpen(item).catch(fail);
  };
  return (
    <div
      data-open-item={item.id}
      className={cn("mb-1.5 rounded-md border bg-card", open && "border-foreground/20")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full cursor-pointer items-start gap-2 px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("mt-0.5 size-3 shrink-0 text-muted-foreground", !open && "-rotate-90")}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium text-sm leading-4.5">{item.title}</span>
          {item.summary && !open ? (
            <span className="truncate text-muted-foreground text-xs">{item.summary}</span>
          ) : null}
          <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
            <span className="rounded bg-muted px-1.5 font-semibold text-2xs">
              {KIND_WORD[item.kind]}
            </span>
            {props.project ? (
              <span className="rounded bg-warning/15 px-1.5 font-semibold text-2xs text-warning-foreground">
                {props.project}
              </span>
            ) : null}
            {item.updated ? (
              <span
                data-testid="open-item-updated"
                className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 font-semibold text-2xs text-primary"
              >
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                Updated
              </span>
            ) : null}
            {closed ? <span className="font-medium">{item.status}</span> : null}
            <span data-testid="open-item-source" className="min-w-0 truncate">
              {props.source ? `${props.source} · ` : ""}
              {ago(item.createdAt, now)}
            </span>
          </span>
        </span>
      </button>
      {open ? (
        <div className="border-t px-3 pt-1 pb-3 text-sm leading-4.5">
          {detail ? null : <p className="mt-2 text-muted-foreground text-xs">Loading…</p>}
          <ol className="mt-2 grid gap-2">
            {briefing.map((entry, index) => (
              <li key={entry.seq} className="grid grid-cols-[2.4rem_1fr] gap-2">
                <span className="pt-px text-muted-foreground text-xs tabular-nums">
                  {time(entry.at)}
                </span>
                <span className="flex flex-col gap-0.5">
                  <span
                    className={cn(
                      "font-semibold text-muted-foreground text-xs",
                      index > 0 && "text-primary",
                    )}
                  >
                    {index === 0 ? (entry.happened ? "What happened" : "Findings") : "Update"}
                  </span>
                  {entry.happened ? <span>{entry.happened}</span> : null}
                  {entry.findings?.map((finding) => (
                    <span key={finding}>{finding}</span>
                  ))}
                </span>
              </li>
            ))}
          </ol>
          {options.length > 0 ? (
            <>
              <h4 className="mt-3 mb-1 font-semibold text-2xs text-muted-foreground uppercase tracking-wide">
                Options
              </h4>
              <div role="radiogroup" aria-label="Options" className="grid gap-1">
                {options.map((option, index) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={option.id === chosen}
                    disabled={closed}
                    onClick={() => setPicked(option.id)}
                    className={cn(
                      "flex items-start gap-2 rounded-md border px-2 py-1.5 text-left",
                      option.id === chosen && "border-primary bg-primary/5",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-4.5 shrink-0 items-center justify-center rounded border font-semibold text-2xs",
                        option.id === chosen
                          ? "border-primary bg-primary text-primary-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {String.fromCharCode(65 + index)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span>{option.label}</span>
                      {/* One line; picking the option shows the rest. */}
                      {option.detail ? (
                        <span
                          className={cn(
                            "text-muted-foreground text-xs",
                            option.id !== chosen && "truncate",
                          )}
                        >
                          {option.detail}
                        </span>
                      ) : null}
                    </span>
                    {option.recommended ? (
                      <span className="font-semibold text-2xs text-primary">Recommended</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {writing ? (
            <>
              <h4 className="mt-3 mb-1 font-semibold text-2xs text-muted-foreground uppercase tracking-wide">
                {needsText ? "Your answer" : "Your note"}
              </h4>
              <textarea
                aria-label={needsText ? "Your answer" : "Your note"}
                placeholder={
                  needsText
                    ? undefined
                    : item.kind === "approve"
                      ? "Sent with your approval"
                      : "Sent as your answer. Pick an option to send it too."
                }
                rows={3}
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="w-full resize-y rounded-md border bg-card px-2 py-1.5 text-sm"
              />
            </>
          ) : null}
          {done.length > 0 ? (
            <>
              <h4 className="mt-3 mb-1 font-semibold text-2xs text-muted-foreground uppercase tracking-wide">
                What I already did
              </h4>
              {done.map((line) => (
                <p key={line} className="m-0">
                  {line}
                </p>
              ))}
            </>
          ) : null}
          {links.length > 0 ? (
            <>
              <h4 className="mt-3 mb-1 font-semibold text-2xs text-muted-foreground uppercase tracking-wide">
                Links
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {links.map((link) => {
                  const href = safeLinkOut(link.url);
                  return href === null ? null : (
                    <a
                      key={link.url}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-full border px-2 py-0.5 font-medium text-xs hover:bg-accent"
                    >
                      {link.title}
                    </a>
                  );
                })}
              </div>
            </>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {closed ? (
              <Button size="compact" variant="outline" onClick={() => run("reopen")}>
                Reopen
              </Button>
            ) : (
              <>
                {item.kind !== "report" && (
                  <>
                    <Button
                      size="compact"
                      disabled={item.kind !== "approve" && reply === undefined}
                      onClick={() => run(item.kind === "approve" ? "approve" : "answer", reply)}
                    >
                      {KIND_WORD[item.kind]}
                    </Button>
                    <Button size="compact" variant="outline" onClick={() => run("decideLater")}>
                      Decide later
                    </Button>
                  </>
                )}
                {canNote && !noting ? (
                  <Button size="compact" variant="ghost" onClick={() => setNoting(true)}>
                    Add note
                  </Button>
                ) : null}
                <Button size="compact" variant="ghost-muted" onClick={() => run("dismiss")}>
                  Dismiss
                </Button>
              </>
            )}
          </div>
          {error ? (
            <p role="alert" className="mt-1.5 text-destructive-foreground text-xs">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

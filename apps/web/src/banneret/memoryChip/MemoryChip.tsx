// Banneret Hub: the composer's memory chip. It says what memory adds to each turn of this chat, in tokens
// and as a share of the chat's context window, and the popover says what is going in. Reading is open to
// every session; only a verified person changes the limits. It adds to no badge and never interrupts
// (docs/hub/prd/PRD-MEM-memory-parity.md, S27, S34).
import {
  MemoryBudgetLimits,
  type MemoryBudgetResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AlertTriangleIcon, BookOpenIcon } from "lucide-react";
import { memo, useEffect, useState, type FormEvent } from "react";
import { ComposerControl } from "../../components/chat/ComposerControl";
import { useComposerMenuProps } from "../../components/chat/composerEventScope";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
import { useChatRead } from "../chat/client";
import { callBudget } from "./client";
import {
  barShape,
  budgetLabel,
  budgetNote,
  budgetParts,
  compactBudgetLabel,
  percentLabel,
  tokensLabel,
} from "./logic";

const REFRESH_MS = 30_000;

function useBudget(thread: ScopedThreadRef, open: boolean) {
  const [revision, refresh] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every turn changes what memory adds, so the chip re-reads while the window is visible
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") refresh((n) => n + 1);
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const key = `${thread.environmentId}:${thread.threadId}`;
  const read = useChatRead(async () => {
    const reply = await callBudget(thread.environmentId, {
      kind: "read",
      threadId: thread.threadId,
    });
    if (!reply.ok) throw new Error(reply.message);
    return { key, result: reply.value };
  }, `${key}:${revision}:${open}`);
  // A failed read, or one for another chat, shows nothing and never an old number.
  return {
    result: read.value?.key === key && !read.error ? read.value.result : undefined,
    refresh: () => refresh((current) => current + 1),
  };
}

function Bar(props: { result: MemoryBudgetResult }) {
  const { budget, limits } = props.result;
  if (!budget || budget.percent === null) return null;
  const { fill, warnAt } = barShape(budget, limits);
  return (
    <div className="grid gap-1">
      <div
        role="img"
        aria-label={`Memory uses ${percentLabel(budget.percent)} of this chat's context window`}
        className="relative h-2 rounded-full bg-muted"
      >
        <div
          data-memory-bar-fill={budget.state}
          className={cn("h-full rounded-full", budget.state === "ok" ? "bg-primary" : "bg-warning")}
          style={{ width: `${fill}%` }}
        />
        <span
          aria-hidden
          className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-foreground/70"
          style={{ left: `${warnAt}%` }}
        />
      </div>
      <div className="grid grid-cols-3 gap-1 text-2xs text-muted-foreground">
        <span>0%</span>
        <span className="text-center">{limits.warnPercent}% warns</span>
        <span className="text-end">{limits.indexOnlyPercent}% titles only</span>
      </div>
    </div>
  );
}

const validLimits = Schema.is(MemoryBudgetLimits);

function BudgetLimitsEditor({
  thread,
  result,
  refresh,
}: {
  thread: ScopedThreadRef;
  result: MemoryBudgetResult;
  refresh: () => void;
}) {
  const [draft, setDraft] = useState<{ warn?: string; indexOnly?: string }>({});
  const [status, setStatus] = useState<{ kind: "saving" } | { kind: "error"; message: string }>();
  const warn = draft.warn ?? String(result.limits.warnPercent);
  const indexOnly = draft.indexOnly ?? String(result.limits.indexOnlyPercent);
  const next = { warnPercent: Number(warn), indexOnlyPercent: Number(indexOnly) };
  const saving = status?.kind === "saving";
  const valid = validLimits(next);
  const changed =
    next.warnPercent !== result.limits.warnPercent ||
    next.indexOnlyPercent !== result.limits.indexOnlyPercent;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!changed || !valid || saving) return;
    setStatus({ kind: "saving" });
    const reply = await callBudget(thread.environmentId, { kind: "setLimits", ...next });
    if (!reply.ok) {
      setStatus({ kind: "error", message: reply.message });
      return;
    }
    setDraft({
      warn: String(reply.value.limits.warnPercent),
      indexOnly: String(reply.value.limits.indexOnlyPercent),
    });
    setStatus(undefined);
    refresh();
  }
  return (
    <form className="grid gap-2 border-t pt-2" onSubmit={(event) => void save(event)}>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <label className="grid gap-1">
          Warning (%)
          <Input
            size="sm"
            type="number"
            min="1"
            max="100"
            value={warn}
            disabled={saving}
            onChange={(event) => setDraft({ ...draft, warn: event.target.value })}
          />
        </label>
        <label className="grid gap-1">
          Titles only (%)
          <Input
            size="sm"
            type="number"
            min="1"
            max="100"
            value={indexOnly}
            disabled={saving}
            onChange={(event) => setDraft({ ...draft, indexOnly: event.target.value })}
          />
        </label>
      </div>
      {result.ceiling && (
        <p className="text-muted-foreground text-xs">
          Company limits: {result.ceiling.warnPercent}% warning, {result.ceiling.indexOnlyPercent}%
          titles only.
        </p>
      )}
      {!valid && (
        <p className="text-xs">Enter whole percentages from 1 to 100. Warning must come first.</p>
      )}
      {status?.kind === "error" && (
        <p role="alert" className="text-destructive-foreground text-xs">
          {status.message}
        </p>
      )}
      <Button
        type="submit"
        size="xs"
        variant="outline"
        className="justify-self-end"
        disabled={!changed || !valid || saving}
      >
        Save limits
      </Button>
    </form>
  );
}

function BudgetPopover(props: {
  result: MemoryBudgetResult;
  thread: ScopedThreadRef;
  refresh: () => void;
}) {
  const { budget, limits } = props.result;
  const person = props.result.person;
  if (!budget) return null;
  return (
    <div className="grid max-h-(--available-height) w-80 max-w-[calc(100vw-2rem)] gap-3 overflow-y-auto p-3 text-sm">
      <h3 className="font-medium">What memory adds to each turn</h3>
      <p className="text-muted-foreground text-xs leading-4">
        {!budget.measured
          ? "Memory's cost for this chat could not be measured just now."
          : budget.window === null
            ? `${tokensLabel(budget.tokens)} tokens a turn. This chat's provider does not say how large its context window is, so no share is shown.`
            : `${tokensLabel(budget.tokens)} of ${tokensLabel(budget.window)} tokens in this chat's context window.`}
      </p>
      <Bar result={props.result} />
      <p
        data-memory-budget-note={budget.state}
        className={cn(
          "text-xs leading-4",
          budget.state === "ok" ? "text-muted-foreground" : "text-warning-foreground",
        )}
      >
        {budgetNote(budget.state, limits, budget.measured)}
      </p>
      {budget.measured && (
        <ul aria-label="What is going in" className="grid gap-1">
          {budgetParts(budget).map((part) => (
            <li key={part.key} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">
                <span className="text-sm">{part.label}</span>
                <span className="block text-muted-foreground text-xs leading-4">{part.hint}</span>
              </span>
              <span className="shrink-0 text-xs tabular-nums">{tokensLabel(part.tokens)}</span>
            </li>
          ))}
        </ul>
      )}
      {person && (
        <BudgetLimitsEditor thread={props.thread} result={props.result} refresh={props.refresh} />
      )}
      <p className="text-muted-foreground text-xs leading-4">
        Token counts are an estimate. Memory is read, never pushed: nothing here notifies you.
      </p>
    </div>
  );
}

export const MemoryChip = memo(function MemoryChip(props: {
  thread: ScopedThreadRef;
  size: "sm" | "xs";
}) {
  const [open, setOpen] = useState(false);
  const menuProps = useComposerMenuProps();
  const { result, refresh } = useBudget(props.thread, open);
  const budget = result?.budget;
  if (!result || !budget || (budget.measured && budget.tokens === 0)) return null;
  const warned = budget.state !== "ok";
  const Icon = warned ? AlertTriangleIcon : BookOpenIcon;
  const label = budgetLabel(budget);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size={props.size}
            className="ps-1.5"
            data-memory-chip={budget.state}
            aria-label={label}
          />
        }
      >
        <Icon
          aria-hidden
          className={cn("size-4", warned ? "text-warning-foreground" : "text-muted-foreground")}
        />
        <span data-composer-control-label className={cn(warned && "text-warning-foreground")}>
          {props.size === "xs" ? compactBudgetLabel(budget) : label}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        {...menuProps}
        side="top"
        align="end"
        collisionAvoidance={{ side: "shift", align: "shift" }}
        className="before:hidden"
        padding="none"
        aria-label="Memory budget"
      >
        <BudgetPopover
          key={props.thread.environmentId}
          result={result}
          thread={props.thread}
          refresh={refresh}
        />
      </PopoverPopup>
    </Popover>
  );
});

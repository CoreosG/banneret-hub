// Banneret Hub: pieces the Enterprise pages share. Every relay string renders as plain text.
import type { BanneretFeedNotMeasured } from "@t3tools/contracts";
import { CloudOffIcon, PauseIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../timestampFormat";
import { notMeasuredReason } from "./relayFeed.logic";
import type { EnvironmentFeed, FeedProblem } from "./relayFeedStore";
import { sourceName } from "./today.logic";
import { RelativeTime } from "./ui/RelativeTime";
import { toneProps } from "./ui/tokens";

// Reads the minute tick because the compiler caches a render-time Date.now().
function useNowMs(): number {
  return Date.parse(`${useNowMinute()}:00.000Z`);
}

export function Age(props: { readonly at: string; readonly prefix?: string }) {
  const label = formatRelativeTimeLabel(props.at, useNowMs());
  if (label === "") return null;
  return (
    <time dateTime={props.at}>
      {props.prefix === undefined ? label : `${props.prefix} ${label}`}
    </time>
  );
}

/** A point in time, for "since <time>" lines. */
export function When(props: { readonly at: string }) {
  return <time dateTime={props.at}>{formatDateTimeTimestamp(props.at, "locale")}</time>;
}

export function ReloadButton(props: {
  readonly label: "Retry" | "Refresh";
  readonly reload: () => Promise<void>;
  readonly retryAt?: number | undefined;
}) {
  const { retryAt } = props;
  const [busy, setBusy] = useState(false);
  const [elapsedAt, setElapsedAt] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the button when the relay's deadline elapses
  useEffect(() => {
    if (retryAt === undefined) return;
    const timer = setTimeout(
      () => setElapsedAt(retryAt),
      Math.min(Math.max(0, retryAt - Date.now()), 2_147_483_647),
    );
    return () => clearTimeout(timer);
  }, [retryAt]);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || (retryAt !== undefined && retryAt !== elapsedAt)}
      onClick={() => {
        setBusy(true);
        void props.reload().finally(() => setBusy(false));
      }}
    >
      <RefreshCwIcon aria-hidden />
      {props.label}
    </Button>
  );
}

export function SourceFailureDetails(props: {
  readonly lines: ReadonlyArray<BanneretFeedNotMeasured>;
}) {
  const line = props.lines.find(({ detail }) => detail?.trim()) ?? props.lines[0];
  if (line === undefined) return null;
  const otherCount = new Set(props.lines.map(({ source }) => source)).size - 1;
  return (
    <span>
      {sourceName(line.label, line.source)} ·{" "}
      {line.detail?.trim().replace(/\.$/, "") || notMeasuredReason(line.reason)}
      {otherCount === 0 ? "." : ` · ${otherCount} more ${otherCount === 1 ? "source" : "sources"}.`}
    </span>
  );
}

/**
 * How fresh the page is: last-known data keeps showing with its age when the relay or this
 * environment cannot answer, and a paused live stream says since when.
 */
export function FeedStatus(props: {
  readonly feed: EnvironmentFeed;
  readonly company: string;
  readonly fetchedAt: string | null;
  readonly problem: FeedProblem | null;
  readonly sourceFailure?: ReactNode;
  readonly retry?: () => Promise<void>;
}) {
  const { feed } = props;
  const away = feed.unreachable || props.problem !== null;
  const failed = away || props.sourceFailure != null;
  if (!failed && (feed.live || feed.liveSince === null)) return null;
  const Icon = failed ? CloudOffIcon : PauseIcon;
  return (
    <div
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs"
      {...toneProps(failed ? "warn" : "muted", "tint", "edge")}
    >
      <Icon
        aria-hidden
        className="size-3.5 shrink-0"
        {...toneProps(failed ? "warn" : "muted", "fg")}
      />
      <span className="min-w-0 flex-[1_1_9rem] break-words">
        {away ? (
          <>
            {props.problem?.message ??
              (feed.unreachable ? "This machine's Banneret Hub cannot be reached." : null)}{" "}
            {props.fetchedAt === null ? (
              `Nothing from ${props.company} yet.`
            ) : (
              <>
                Showing what {props.company} said <RelativeTime at={props.fetchedAt} />.
              </>
            )}
          </>
        ) : props.sourceFailure != null ? (
          props.sourceFailure
        ) : feed.liveSince === null ? null : (
          <>
            Live updates paused <RelativeTime at={feed.liveSince} kind="duration" />.
          </>
        )}
      </span>
      {props.retry === undefined || !failed ? null : (
        <span className="ms-auto shrink-0">
          <ReloadButton
            label="Retry"
            reload={props.retry}
            retryAt={Math.max(props.problem?.retryAt ?? 0, feed.snapshotRetryAt ?? 0) || undefined}
          />
        </span>
      )}
    </div>
  );
}

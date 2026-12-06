// Banneret Hub: what a recipe's runs in this channel did, for its owner. A kept result waits here for the
// owner's Post or Discard; nothing posts by itself. Other people never see this list.
import type { BanneretRecipeRun } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import type { RelayTarget } from "../enrolmentStore";
import { useChatRead } from "./client";
import { decideKept, recipeRuns } from "./recipes";

const STATE_TEXT: Record<BanneretRecipeRun["state"], string> = {
  queued: "Waiting to start",
  awaiting_ok: "Waiting for your OK in Needs you",
  running: "Running",
  stopping: "Stopping",
  posting: "Posting",
  skipped: "Skipped",
  kept: "Kept for you",
  posted: "Posted",
  discarded: "Discarded",
  failed: "Failed",
  expired: "Could not start in time",
};
const REASON_TEXT: Record<string, string> = {
  no_result: "It ended with no result.",
  timed_out: "It took too long and was stopped.",
  start_window: "Its start window passed.",
  kept_by_rule: "This recipe keeps every result.",
};
const reasonText = (reason: string) =>
  REASON_TEXT[reason] ??
  (reason.startsWith("post_refused") ? "The relay refused to post it." : reason);

/** Refreshes while the list is open: a run changes on this machine without any chat event. */
const REFRESH_MS = 10_000;

export function RecipeRunsList({
  target,
  recipeId,
  conversationId,
}: {
  target: RelayTarget;
  recipeId: string;
  conversationId: string;
}) {
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer kept while mounted: a run changes on this machine with no chat event
  useEffect(() => {
    const timer = setInterval(() => setRevision((n) => n + 1), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const runs = useChatRead(() => recipeRuns(target, recipeId), revision);
  const here = (runs.value ?? []).filter((r) => r.conversationId === conversationId).slice(0, 5);
  async function decide(run: BanneretRecipeRun, decision: "post" | "discard") {
    try {
      await decideKept(target, run.deliveryId, decision);
      setError("");
      setRevision((n) => n + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not do that.");
    }
  }
  if (here.length === 0) return null;
  return (
    <ul data-recipe-runs className="mt-1 grid gap-1.5 border-s ps-2 text-xs">
      {here.map((run) => (
        <li key={run.deliveryId} className="grid gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{STATE_TEXT[run.state]}</span>
            <time className="text-muted-foreground" dateTime={run.createdAt}>
              {new Date(run.createdAt).toLocaleString()}
            </time>
            {run.reason && run.state !== "posted" && (
              <span className="text-muted-foreground">{reasonText(run.reason)}</span>
            )}
          </span>
          {run.state === "kept" && (
            <>
              <p className="whitespace-pre-wrap rounded border p-1.5" data-recipe-draft>
                {run.draft}
              </p>
              <span className="flex gap-2">
                <Button size="xs" onClick={() => void decide(run, "post")}>
                  Post
                </Button>
                <Button size="xs" variant="outline" onClick={() => void decide(run, "discard")}>
                  Discard
                </Button>
              </span>
            </>
          )}
        </li>
      ))}
      {error && <li role="alert">{error}</li>}
    </ul>
  );
}

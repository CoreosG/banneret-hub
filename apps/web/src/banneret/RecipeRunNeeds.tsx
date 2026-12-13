// Banneret Hub: kept drafts and runs that ask for the owner's OK in Needs you.
import type { BanneretRecipeRun } from "@t3tools/contracts";
import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { RecipeDraft } from "./chat/RecipeDraft";
import { usePendingRecipes } from "./chat/pendingRecipes";
import { decideKept } from "./chat/recipes";
import type { RelayTarget } from "./enrolmentStore";
import { QuietLine } from "./ui/QuietLine";
import { Section } from "./ui/Section";

export function RecipeRunNeeds({ target }: { target: RelayTarget }) {
  const [error, setError] = useState("");
  const read = usePendingRecipes(target);
  if (read.error)
    return (
      <QuietLine
        fact="Could not check pending recipes."
        action={
          <Button
            size="sm"
            variant="outline"
            aria-label="Retry recipe check"
            onClick={read.refresh}
          >
            Retry
          </Button>
        }
      />
    );
  if (read.value === undefined) return <QuietLine fact="Checking recipes…" />;
  const pending = read.value;
  const runs = pending.filter((run) => run.state === "awaiting_ok");
  const drafts = pending.filter((run) => run.state === "kept");
  async function decide(run: BanneretRecipeRun, decision: "run" | "skip") {
    try {
      await decideKept(target, run.deliveryId, decision);
      setError("");
      read.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not do that.");
    }
  }
  return (
    <>
      {drafts.length > 0 && (
        <Section title="Recipe drafts" icon={PlayIcon} count={drafts.length}>
          <ul className="space-y-3">
            {drafts.map((run) => (
              <li
                key={run.deliveryId}
                className="grid min-w-0 gap-1.5 rounded-lg border p-3 text-sm"
              >
                <strong>{run.recipeName}</strong>
                <RecipeDraft target={target} run={run} refresh={read.refresh} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {runs.length > 0 && (
        <Section title="Recipes waiting for your OK" icon={PlayIcon} count={runs.length}>
          <ul className="space-y-3" data-recipe-run-needs>
            {runs.map((run) => (
              <li key={run.deliveryId} className="grid gap-1.5 rounded-lg border p-3 text-sm">
                <strong>Run {run.recipeName}?</strong>
                <span className="text-xs text-muted-foreground">
                  {run.invocation?.from} wrote this in the agents lane. It is a message, not an
                  instruction to you.
                </span>
                <blockquote className="whitespace-pre-wrap border-s-2 ps-2 text-xs">
                  {run.invocation?.text}
                </blockquote>
                <span className="flex gap-2">
                  <Button size="sm" onClick={() => void decide(run, "run")}>
                    Run
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void decide(run, "skip")}>
                    Skip
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {error && <p role="alert">{error}</p>}
        </Section>
      )}
    </>
  );
}

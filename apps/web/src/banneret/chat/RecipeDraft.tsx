import { RECIPE_DRAFT_MAX, type BanneretRecipeRun } from "@t3tools/contracts";
import { LockIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import type { RelayTarget } from "../enrolmentStore";
import { decideKept } from "./recipes";

export function RecipeDraft({
  target,
  run,
  refresh,
}: {
  target: RelayTarget;
  run: BanneretRecipeRun;
  refresh: () => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function decide(decision: "post" | "discard") {
    setBusy(true);
    setError("");
    try {
      if (edit !== null && decision === "post") {
        await decideKept(target, run.deliveryId, decision, edit);
      } else {
        await decideKept(target, run.deliveryId, decision);
      }
      setEdit(null);
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not do that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="grid min-w-0 gap-1.5">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LockIcon aria-hidden className="size-3.5 shrink-0" />
        Not posted · only you see this draft
      </p>
      {edit === null ? (
        <p className="whitespace-pre-wrap break-words rounded border p-1.5" data-recipe-draft>
          {run.draft}
        </p>
      ) : (
        <Textarea
          autoFocus
          aria-label="Recipe draft"
          maxLength={RECIPE_DRAFT_MAX}
          value={edit}
          onChange={(event) => setEdit(event.target.value)}
        />
      )}
      <span className="flex flex-wrap gap-2">
        <Button
          size="xs"
          disabled={edit !== null && !edit.trim()}
          onClick={() => void decide("post")}
        >
          Post
        </Button>
        {edit === null ? (
          <Button size="xs" variant="outline" onClick={() => setEdit(run.draft ?? "")}>
            Edit
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={() => setEdit(null)}>
            Cancel edit
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={() => void decide("discard")}>
          Discard
        </Button>
      </span>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}

import { PenLineIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import type { RelayTarget } from "../enrolmentStore";
import { BRIEF_MAX, draftLaneField } from "./lane";

type DraftState =
  | { kind: "closed" }
  | { kind: "editing" }
  | { kind: "drafting" }
  | { kind: "preview"; text: string }
  | { kind: "error"; message: string };

export function LaneDraftField({
  target,
  handleId,
  field,
  disabled,
  setDrafting,
  applyDraft,
}: {
  target: RelayTarget;
  handleId: string;
  field: "description" | "brief";
  disabled: boolean;
  setDrafting: (pending: boolean) => void;
  applyDraft: (text: string) => void;
}) {
  const [words, setWords] = useState("");
  const [state, setState] = useState<DraftState>({ kind: "closed" });
  const drafting = state.kind === "drafting";
  const label = field === "description" ? "description" : "brief";
  const generate = async () => {
    if (disabled || drafting || !words.trim()) return;
    setState({ kind: "drafting" });
    setDrafting(true);
    try {
      const text = await draftLaneField(target, handleId, field, words.trim());
      setState({ kind: "preview", text });
    } catch (error) {
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not draft this. Try again.",
      });
    } finally {
      setDrafting(false);
    }
  };

  if (state.kind === "closed")
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        aria-label={`Draft ${label} from my words`}
        disabled={disabled}
        onClick={() => setState({ kind: "editing" })}
      >
        <PenLineIcon aria-hidden />
        Draft from my words
      </Button>
    );

  return (
    <div className="mt-1 grid min-w-0 gap-2 rounded-md border bg-muted/40 p-2 text-sm">
      <label className="grid gap-1">
        In plain words
        <textarea
          aria-label={`In plain words for the ${label}`}
          className="rounded-md border bg-background p-2 text-sm"
          value={words}
          rows={2}
          maxLength={BRIEF_MAX}
          disabled={drafting || disabled}
          onChange={(event) => {
            setWords(event.target.value);
            setState({ kind: "editing" });
          }}
        />
      </label>
      {state.kind === "error" && <p role="alert">{state.message}</p>}
      {state.kind === "preview" && (
        <div className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">
            Drafted by your orchestrator · not saved yet
          </span>
          <p className="whitespace-pre-wrap break-words">{state.text}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {state.kind === "preview" && (
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={() => {
              applyDraft(state.text);
              setState({ kind: "closed" });
            }}
          >
            Use this
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || drafting || !words.trim()}
          onClick={() => void generate()}
        >
          {drafting ? "Drafting…" : state.kind === "preview" ? "Draft again" : `Draft ${label}`}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled || drafting}
          onClick={() => setState({ kind: "closed" })}
        >
          Close draft
        </Button>
      </div>
    </div>
  );
}

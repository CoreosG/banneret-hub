// Banneret Hub: notes about the person that sit in a company workspace, offered once in their
// orchestrator's review to move to Personal. Nothing moves unless they pick it. PromoteNotes wires it.
import { BrainIcon, CheckIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";

export interface PersonalNoteCandidate {
  readonly id: string;
  readonly text: string;
  /** Why it was suggested: "About you" or "How you like to work". */
  readonly about: string;
}

export function PromoteNotesCard({
  notes,
  picked,
  onToggle,
  onMove,
  onKeep,
}: {
  readonly notes: ReadonlyArray<PersonalNoteCandidate>;
  /** Nothing is ticked at the start: a note from a company workspace may belong to the company. */
  readonly picked: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly onMove: () => void;
  readonly onKeep: () => void;
}) {
  return (
    <section
      aria-label="Some notes here are about you"
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <BrainIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        Some notes here are about you
      </h3>
      <p className="text-muted-foreground text-sm">
        Move them to Personal to use them in every workspace. Personal notes never go to a company.
      </p>
      <ul className="divide-y rounded-lg border">
        {notes.map((note) => (
          <li key={note.id}>
            <label className="flex items-start gap-2.5 px-3 py-2.5 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={picked.has(note.id)}
                onCheckedChange={() => onToggle(note.id)}
              />
              <span className="flex flex-col">
                <span>{note.text}</span>
                <span className="text-muted-foreground text-xs">{note.about}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p className="flex items-center gap-1.5 text-warning-foreground text-xs">
        <InfoIcon className="size-3.5 shrink-0" aria-hidden />
        Move only what is yours. A note about how the company works may not be yours to take.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={picked.size === 0} onClick={onMove}>
          {picked.size > 0 ? `Move ${picked.size} to Personal` : "Move to Personal"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onKeep}>
          Keep them here
        </Button>
      </div>
    </section>
  );
}

/** What is left of the card once it is answered. */
export function PromoteNotesAnswer({
  answer,
  moved,
  company,
  onUndo,
}: {
  readonly answer: "moved" | "kept" | "nothing";
  readonly moved: number;
  readonly company: string;
  readonly onUndo: () => void;
}) {
  const Icon = answer === "kept" ? CheckIcon : CircleCheckIcon;
  return (
    <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
      <Icon className="size-4 shrink-0" aria-hidden />
      {answer === "moved"
        ? `${moved} ${moved === 1 ? "note" : "notes"} moved to Personal.`
        : answer === "kept"
          ? `Kept in ${company}. You can still move a note from the Memory page.`
          : "Nothing to review."}
      {answer === "moved" ? (
        <Button size="xs" variant="link" onClick={onUndo}>
          Undo
        </Button>
      ) : null}
    </p>
  );
}

export function PromoteNotesFailed({
  note,
  failed,
  tried,
  company,
  onRetry,
}: {
  /** The first note that did not move. */
  readonly note: string;
  readonly failed: number;
  readonly tried: number;
  readonly company: string;
  readonly onRetry: () => void;
}) {
  return (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>
        {failed} of {tried} {tried === 1 ? "note" : "notes"} didn't move
      </AlertTitle>
      <AlertDescription>
        “{note}” is still in {company}.
        {failed > 1 ? ` So ${failed === 2 ? "is 1 other" : `are ${failed - 1} others`}.` : ""}
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </AlertAction>
    </Alert>
  );
}

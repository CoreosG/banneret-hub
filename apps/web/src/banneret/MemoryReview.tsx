import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { countLabel } from "./countLabel";
import { memoryNoteCountLabel } from "./memoryCounts";
import type {
  MemoryCaptureConfirmation,
  MemoryReviewAction,
  MemoryReviewNote,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { Section } from "./ui/Section";

type Apply = (action: MemoryReviewAction) => Promise<void>;
export type CaptureAction = (
  input:
    | { batch: string; notes: readonly MemoryReviewNote[] }
    | {
        confirmationId: string;
        sourceThread?: NonNullable<MemoryReviewNote["origin"]>["threadId"] | undefined;
      },
) => Promise<MemoryCaptureConfirmation | null>;

function NoteRestrictions({ note }: { note: MemoryReviewNote }) {
  if (!note.file && !note.pathGlobs?.length && !note.providers?.length) return null;
  return (
    <dl className="grid gap-1 text-xs text-muted-foreground">
      {note.file && (
        <div>
          <dt className="inline font-medium">File </dt>
          <dd className="inline break-all">{note.file}</dd>
        </div>
      )}
      {!!note.pathGlobs?.length && (
        <div>
          <dt className="inline font-medium">Paths </dt>
          <dd className="inline break-all">{note.pathGlobs.join(", ")}</dd>
        </div>
      )}
      {!!note.providers?.length && (
        <div>
          <dt className="inline font-medium">Providers </dt>
          <dd className="inline">{note.providers.join(", ")}</dd>
        </div>
      )}
    </dl>
  );
}
export function MemoryReview({
  note,
  locked,
  from,
  apply,
  writable,
}: {
  note: MemoryReviewNote;
  locked?: boolean;
  from?: string | undefined;
  apply: Apply;
  writable: boolean;
}) {
  const [mode, setMode] = useState<"edit" | "flag" | "delete" | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const proposed = note.trust === "proposed";
  const disputed = note.trust === "disputed";
  async function save(action: MemoryReviewAction) {
    setBusy(true);
    setError("");
    try {
      await apply(action);
      setMode(null);
      setError("");
    } catch {
      setError("Could not save. Review the latest note and try again.");
    }
    setBusy(false);
  }
  function button(label: string, action: () => void) {
    return (
      <button type="button" className="rounded border px-2 py-1 hover:bg-accent" onClick={action}>
        {label}
      </button>
    );
  }
  return (
    <article className="grid gap-1.5 break-words border-b px-3 py-2 text-sm">
      <strong>{note.kind === "skill" ? `Skill · ${note.scope} · ${note.source}` : note.key}</strong>
      {from && <p className="text-xs text-muted-foreground">From {from}</p>}
      {locked && <p>Not used: locked by the company.</p>}
      {note.previousSkill && (
        <details>
          <summary>Compare with current skill</summary>
          <pre className="whitespace-pre-wrap">{note.previousSkill}</pre>
        </details>
      )}
      <p className="whitespace-pre-wrap">{note.text}</p>
      <NoteRestrictions note={note} />
      {proposed && (
        <p className="text-xs text-muted-foreground">
          Source: <span className="whitespace-pre-line">{note.source}</span>
          <br />
          Why: {note.why || "No reason supplied."}
        </p>
      )}
      {note.alternative && (
        <p className="whitespace-pre-wrap">Repository text: {note.alternative}</p>
      )}
      {disputed && (
        <p>
          Flagged by {note.flaggedBy || "Unknown"}: {note.reason}. Treated as unconfirmed until you
          resolve it.
        </p>
      )}
      {writable && (
        <fieldset disabled={busy} className="flex flex-wrap items-center gap-1.5 text-xs">
          {mode === "edit" || mode === "flag" ? (
            <>
              <textarea
                aria-label={mode === "flag" ? "Reason" : "Note text"}
                className="w-full rounded border p-2"
                maxLength={mode === "flag" ? 512 : 4096}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                disabled={!draft.trim()}
                onClick={() =>
                  void save(
                    mode === "flag"
                      ? { kind: "flag", reason: draft.trim() }
                      : {
                          kind: proposed ? "editConfirm" : disputed ? "editKeep" : "edit",
                          text: draft.trim(),
                        },
                  )
                }
              >
                {mode === "flag"
                  ? "Submit flag"
                  : proposed
                    ? "Save and confirm"
                    : disputed
                      ? "Save and keep"
                      : "Save"}
              </button>
              {button("Cancel", () => setMode(null))}
            </>
          ) : (
            <>
              {proposed &&
                button(
                  note.alternative ? "Keep this machine’s text" : "Confirm",
                  () => void save({ kind: "confirm" }),
                )}
              {note.alternative &&
                button(
                  "Use repository text",
                  () => void save({ kind: "editConfirm", text: note.alternative! }),
                )}
              {disputed && button("Keep", () => void save({ kind: "keep" }))}
              {button(proposed ? "Edit then confirm" : "Edit", () => {
                setDraft(note.text);
                setMode("edit");
              })}
              {!proposed && !disputed && (
                <>
                  {button(
                    note.trust === "pinned" ? "Unpin" : "Pin",
                    () => void save({ kind: note.trust === "pinned" ? "unpin" : "pin" }),
                  )}
                  {button("Flag", () => {
                    setDraft("");
                    setMode("flag");
                  })}
                  {(note.trust === "stale" || note.trust === "archived") &&
                    button("Keep it", () => void save({ kind: "refresh" }))}
                </>
              )}
              {button(proposed ? "Dismiss" : "Remove", () => {
                setError("");
                setMode("delete");
              })}
            </>
          )}
        </fieldset>
      )}
      <AlertDialog
        open={mode === "delete"}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setMode(null);
            setError("");
          }
        }}
      >
        <AlertDialogPopup initialFocus={cancel}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {proposed ? "Dismiss this proposal?" : "Remove this note?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {proposed
                ? "This permanently deletes the proposal."
                : "This permanently deletes the note and its review history."}
            </AlertDialogDescription>
            {error && <p role="alert">{error}</p>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose ref={cancel} render={<Button variant="outline" disabled={busy} />}>
              Cancel
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void save({ kind: proposed ? "dismiss" : "remove" })}
            >
              {proposed ? "Dismiss proposal" : "Remove note"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {mode !== "delete" && error && <p role="alert">{error}</p>}
    </article>
  );
}

function CaptureCard({
  notes,
  from,
  apply,
  onConfirm,
  writable,
}: {
  notes: readonly MemoryReviewNote[];
  from: (note: MemoryReviewNote) => string | undefined;
  apply: (note: MemoryReviewNote, action: MemoryReviewAction) => Promise<void>;
  onConfirm: () => Promise<void>;
  writable: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const remaining = notes.filter((note) => !dismissed.includes(note.key));
  if (!remaining.length) return null;
  async function save(run: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try {
      await run();
    } catch {
      setError(true);
    }
    setBusy(false);
  }
  return (
    <section
      aria-label="Memory proposals"
      className="min-w-0 rounded-lg border bg-card p-3 text-card-foreground sm:p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{countLabel(remaining.length, "proposed note")}</h2>
        {writable && (
          <Button
            size="sm"
            disabled={busy || remaining.length !== notes.length}
            onClick={() => void save(onConfirm)}
          >
            Confirm all {remaining.length}
          </Button>
        )}
      </header>
      <ul className="mt-3 divide-y border-y">
        {remaining.slice(0, expanded ? remaining.length : 5).map((note) => (
          <li key={note.key} className="min-w-0 py-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-44 break-words text-sm">
                {selected !== note.key && (
                  <>
                    <p className="whitespace-pre-wrap">{note.text}</p>
                    <p className="text-xs text-muted-foreground">
                      {note.kind} · {note.source}
                    </p>
                    {from(note) && (
                      <p className="text-xs text-muted-foreground">From {from(note)}</p>
                    )}
                    <NoteRestrictions note={note} />
                  </>
                )}
              </div>
              <div className="flex max-w-full shrink-0 items-center gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  aria-expanded={selected === note.key}
                  onClick={() => setSelected(selected === note.key ? undefined : note.key)}
                >
                  {selected === note.key ? "Close review" : "Review"}
                </Button>
                {writable && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Dismiss ${note.key}`}
                    onClick={() =>
                      void save(async () => {
                        await apply(note, { kind: "dismiss" });
                        setDismissed((keys) => [...keys, note.key]);
                      })
                    }
                  >
                    ×
                  </Button>
                )}
              </div>
            </div>
            {selected === note.key && (
              <MemoryReview
                note={note}
                from={from(note)}
                locked={false}
                writable={writable && !busy}
                apply={(action) => apply(note, action)}
              />
            )}
          </li>
        ))}
      </ul>
      {remaining.length > 5 && (
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer" : `+${remaining.length - 5} more`}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm">
          The proposals changed. Try again.
        </p>
      )}
    </section>
  );
}

export function useMemoryCaptureReview(scope = "") {
  const [undo, setUndo] = useState<
    readonly (MemoryCaptureConfirmation & {
      scope: string;
      batch: string;
      count: number;
      sourceThread?: NonNullable<MemoryReviewNote["origin"]>["threadId"] | undefined;
    })[]
  >([]);
  const [confirmed, setConfirmed] = useState<
    ReadonlyMap<string, { scope: string; versions: ReadonlyMap<string, string> }>
  >(new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire the mounted Undo notices against the browser clock
  useEffect(() => {
    if (!undo.length) return;
    const expires = Math.min(...undo.map((item) => item.expiresAt));
    const timer = window.setTimeout(
      () => setUndo((items) => items.filter((item) => item.expiresAt > Date.now())),
      Math.max(0, expires - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [undo]);
  return {
    undo: undo.filter((item) => item.scope === scope),
    confirmed(note: MemoryReviewNote) {
      const batch = note.captureBatch && confirmed.get(note.captureBatch);
      return Boolean(
        note.trust === "proposed" &&
        batch &&
        batch.scope === scope &&
        batch.versions.get(note.key) === note.version,
      );
    },
    record(receipt: MemoryCaptureConfirmation, batch: string, notes: readonly MemoryReviewNote[]) {
      const versions = new Map(notes.map(({ key, version }) => [key, version]));
      setConfirmed((batches) => new Map(batches).set(batch, { scope, versions }));
      if (receipt.expiresAt > Date.now())
        setUndo((items) => [
          ...items,
          {
            ...receipt,
            scope,
            batch,
            count: notes.length,
            sourceThread: notes[0]?.origin?.threadId,
          },
        ]);
    },
    finish(item: (typeof undo)[number], restored: boolean) {
      if (restored)
        setConfirmed((batches) => new Map([...batches].filter(([batch]) => batch !== item.batch)));
      setUndo((items) => items.filter(({ id }) => id !== item.id));
    },
  };
}

export function MemoryNotes({
  notes,
  lockedSkills,
  confirmBatch,
  capture,
  threadId,
  expanded,
  writable,
  apply,
}: {
  notes: readonly MemoryReviewNote[];
  lockedSkills?: readonly string[];
  expanded: boolean;
  confirmBatch?: (batch: string, notes: readonly MemoryReviewNote[]) => Promise<void>;
  capture?: (ReturnType<typeof useMemoryCaptureReview> & { apply: CaptureAction }) | undefined;
  threadId?: string | undefined;
  writable: boolean;
  apply: (note: MemoryReviewNote, action: MemoryReviewAction) => Promise<void>;
}) {
  const [kind, setKind] = useState("");
  const [scope, setScope] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [undoing, setUndoing] = useState(false);
  const captures = new Map<string, MemoryReviewNote[]>();
  if (!expanded && capture)
    for (const note of notes) {
      if (note.trust !== "proposed" || !note.captureBatch || capture.confirmed(note)) continue;
      const group = captures.get(note.captureBatch) ?? [];
      group.push(note);
      captures.set(note.captureBatch, group);
    }
  const from = (note: MemoryReviewNote) =>
    threadId && note.origin?.threadId !== threadId ? note.origin?.title : undefined;
  const row = (note: MemoryReviewNote) => (
    <MemoryReview
      key={note.key + ":" + note.version}
      note={note}
      from={from(note)}
      locked={note.kind === "skill" && Boolean(lockedSkills?.includes(note.source))}
      writable={writable}
      apply={(action) => apply(note, action)}
    />
  );
  return (
    <div
      data-captured={captures.size > 0}
      className="max-h-[35dvh] overflow-y-auto overscroll-contain data-[captured=true]:max-h-[60dvh] in-data-[memory-scroll]:max-h-none in-data-[memory-scroll]:overflow-visible"
    >
      {expanded && (
        <div className="grid gap-2 p-2">
          <div className="flex gap-3 text-xs">
            <label>
              Kind{" "}
              <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">All kinds</option>
                {["user", "feedback", "project", "reference", "skill"].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <label>
              Scope{" "}
              <select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">All scopes</option>
                {["personal", "project"].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
          </div>
          {writable &&
            confirmBatch &&
            [
              ...new Set(
                notes.flatMap((n) => (n.trust === "proposed" && n.batch ? [n.batch] : [])),
              ),
            ].map((batch) => {
              const pending = notes.filter((n) => n.trust === "proposed" && n.batch === batch);
              return (
                <button
                  key={batch}
                  disabled={confirming}
                  onClick={async () => {
                    setConfirming(true);
                    setBatchError("");
                    try {
                      await confirmBatch(batch, pending);
                    } catch {
                      setBatchError("Confirmation interrupted. Review remaining proposals.");
                    }
                    setConfirming(false);
                  }}
                >
                  Confirm {countLabel(pending.length, "imported note")} from batch{" "}
                  {batch?.slice(0, 8)}
                </button>
              );
            })}
          {batchError && <p role="alert">{batchError}</p>}
          {!notes.length && <p>No matching notes.</p>}
          {["proposed", "disputed", "pinned", "trusted", "confirmed", "stale", "archived"].map(
            (trust) => {
              const group = notes.filter(
                (n) =>
                  n.trust === trust && (!kind || n.kind === kind) && (!scope || n.scope === scope),
              );
              return (
                group.length > 0 && (
                  <Section key={trust} title={memoryNoteCountLabel(group.length, trust)}>
                    {group.map(row)}
                  </Section>
                )
              );
            },
          )}
        </div>
      )}
      {!expanded &&
        notes
          .filter(
            (n) =>
              (n.trust === "proposed" && (!n.captureBatch || !capture)) || n.trust === "disputed",
          )
          .map((n) => (
            <Section
              key={n.key}
              title={n.trust === "proposed" ? "Proposed note · unconfirmed" : "Disputed note"}
              attention
            >
              {row(n)}
            </Section>
          ))}
      {capture &&
        Array.from(captures, ([batch, pending]) => (
          <CaptureCard
            key={batch}
            notes={pending}
            from={from}
            apply={apply}
            writable={writable}
            onConfirm={async () => {
              const receipt = await capture.apply({ batch, notes: pending });
              if (!receipt) throw new Error("Missing confirmation receipt.");
              setBatchError("");
              capture.record(receipt, batch, pending);
            }}
          />
        ))}
      {!expanded &&
        capture &&
        capture.undo.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm text-card-foreground"
          >
            <span role="status">Confirmed {countLabel(item.count, "note")}</span>
            <Button
              size="xs"
              variant="outline"
              disabled={undoing || !writable}
              onClick={async () => {
                setUndoing(true);
                try {
                  await capture.apply({
                    confirmationId: item.id,
                    ...(item.sourceThread && { sourceThread: item.sourceThread }),
                  });
                  capture.finish(item, true);
                } catch {
                  setBatchError("Could not undo this confirmation.");
                  capture.finish(item, false);
                }
                setUndoing(false);
              }}
            >
              Undo
            </Button>
          </div>
        ))}
      {!expanded && batchError && <p role="alert">{batchError}</p>}
    </div>
  );
}

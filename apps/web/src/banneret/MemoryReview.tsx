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
  MemoryProposalConfirmation,
  MemoryReviewAction,
  MemoryReviewNote,
} from "@t3tools/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { Section } from "./ui/Section";
import { FunnelLine, LayerBadge, layerCounts } from "./MemoryFunnel";

type Apply = (action: MemoryReviewAction) => Promise<void>;
type ProposalAction = (
  input: { notes: readonly MemoryReviewNote[] } | { confirmationId: string },
) => Promise<MemoryProposalConfirmation | null>;

/** Where a note applies, beyond its layer: a file, paths or providers. Nothing when it is unrestricted. */
export function NoteRestrictions({ note }: { note: MemoryReviewNote }) {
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
// Generated note and capture IDs and linked-file hashes identify records, not titles.
const generatedNoteKey =
  /^(?:(?:note|captured)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|linked-[a-z0-9-]{1,48}-[a-f0-9]{16})$/;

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
  const dismiss = useRef<HTMLButtonElement>(null);
  const generated = note.kind !== "skill" && generatedNoteKey.test(note.key);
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
  function button(label: string, action: () => void, ref?: typeof dismiss) {
    return (
      <button
        ref={ref}
        type="button"
        className="rounded border px-2 py-1 hover:bg-accent"
        onClick={action}
      >
        {label}
      </button>
    );
  }
  return (
    <article className="grid gap-1.5 break-words border-b px-3 py-2 text-sm">
      {!generated && (
        <div className="flex flex-wrap items-center gap-1.5">
          <strong className="min-w-0 [overflow-wrap:anywhere]">
            {note.kind === "skill" ? `Skill · ${note.scope} · ${note.source}` : note.key}
          </strong>
          <LayerBadge scope={note.scope} />
        </div>
      )}
      {from && !note.funnel && <p className="text-xs text-muted-foreground">From {from}</p>}
      {locked && <p>Not used: locked by the company.</p>}
      {note.previousSkill && (
        <details>
          <summary>Compare with current skill</summary>
          <pre className="whitespace-pre-wrap">{note.previousSkill}</pre>
        </details>
      )}
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
      {generated && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <LayerBadge scope={note.scope} />
          {!proposed && note.key.startsWith("linked-") && (
            <span className="min-w-0 [overflow-wrap:anywhere]">{note.source}</span>
          )}
        </div>
      )}
      <NoteRestrictions note={note} />
      {proposed && <FunnelLine note={note} />}
      {proposed && (
        <p className="text-xs text-muted-foreground">
          Source: <span className="whitespace-pre-line">{note.source}</span>
          <br />
          Why: {note.why || "No reason supplied."}
        </p>
      )}
      {note.alternative && (
        <p className="whitespace-pre-wrap">
          {note.alternativeSource === "relay" ? "Relay copy text" : "Repository text"}:{" "}
          {note.alternative}
        </p>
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
                  note.alternativeSource === "relay"
                    ? "Use relay copy text"
                    : "Use repository text",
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
              {button(
                proposed ? "Dismiss" : "Remove",
                () => {
                  setError("");
                  setMode("delete");
                },
                dismiss,
              )}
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
        <AlertDialogPopup
          initialFocus={cancel}
          finalFocus={() => (dismiss.current?.isConnected ? dismiss.current : false)}
        >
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

function ProposalCard({
  notes,
  from,
  apply,
  onConfirm,
  retarget,
  lockedSkills,
  writable,
}: {
  notes: readonly MemoryReviewNote[];
  retarget?:
    | ((note: MemoryReviewNote, scope: "project" | "workspace" | "personal") => Promise<void>)
    | undefined;
  from: (note: MemoryReviewNote) => string | undefined;
  apply: (note: MemoryReviewNote, action: MemoryReviewAction) => Promise<void>;
  onConfirm: (pending: readonly MemoryReviewNote[]) => Promise<void>;
  lockedSkills: readonly string[] | undefined;
  writable: boolean;
}) {
  const rowsId = useId();
  const [expanded, setExpanded] = useState(false);
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const { key } of notes) {
    if (names.has(key)) repeated.add(key);
    names.add(key);
  }
  const rowId = (note: MemoryReviewNote) => JSON.stringify([note.scope, note.key, note.version]);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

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
        <h2 className="text-sm font-semibold">{countLabel(notes.length, "proposed note")}</h2>
        {/* A Personal or Workspace note reaches further than one project, so each needs its own look. */}
        {writable && notes.length > 1 && notes.every((note) => note.scope === "project") && (
          <Button size="sm" disabled={busy} onClick={() => void save(() => onConfirm(notes))}>
            Confirm all {notes.length}
          </Button>
        )}
      </header>
      <ul id={rowsId} className="mt-3 divide-y border-y">
        {notes.slice(0, expanded ? notes.length : 5).map((note) => {
          const open = selected === rowId(note);
          const sharedName = repeated.has(note.key);
          const label = sharedName ? note.key + " in " + note.scope : note.key;
          return (
            <li key={rowId(note)} className="min-w-0 py-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 basis-44 break-words text-sm">
                  {!open && (
                    <>
                      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
                      <p className="text-xs text-muted-foreground">
                        {sharedName && <LayerBadge scope={note.scope} />} {note.kind} ·{" "}
                        {note.source}
                      </p>
                      {from(note) && !note.funnel && (
                        <p className="text-xs text-muted-foreground">From {from(note)}</p>
                      )}
                      <FunnelLine
                        note={note}
                        change={writable && retarget ? (scope) => retarget(note, scope) : undefined}
                      />
                      <NoteRestrictions note={note} />
                    </>
                  )}
                </div>
                <div className="flex max-w-full shrink-0 items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    aria-expanded={open}
                    aria-label={
                      sharedName ? (open ? "Close review of " : "Review ") + label : undefined
                    }
                    onClick={() => setSelected(open ? undefined : rowId(note))}
                  >
                    {open ? "Close review" : "Review"}
                  </Button>
                  {writable && !open && (
                    <Button
                      size="xs"
                      disabled={busy}
                      aria-label={`Confirm ${label}`}
                      onClick={() => void save(() => onConfirm([note]))}
                    >
                      Confirm
                    </Button>
                  )}
                  {writable && !open && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Dismiss ${label}`}
                      onClick={() => void save(() => apply(note, { kind: "dismiss" }))}
                    >
                      ×
                    </Button>
                  )}
                </div>
              </div>
              {open && (
                <MemoryReview
                  note={note}
                  from={from(note)}
                  locked={note.kind === "skill" && Boolean(lockedSkills?.includes(note.source))}
                  writable={writable && !busy}
                  apply={(action) =>
                    action.kind === "confirm" ? onConfirm([note]) : apply(note, action)
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      {notes.length > 5 && (
        <Button
          size="xs"
          variant="ghost"
          aria-controls={rowsId}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer" : `+${notes.length - 5} more`}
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

export function useMemoryProposalReview(scope: string, send: ProposalAction) {
  const [undo, setUndo] = useState<
    readonly (MemoryProposalConfirmation & { scope: string; count: number })[]
  >([]);
  const [resolved, setResolved] = useState<ReadonlyMap<string, string>>(new Map());
  const keyOf = (note: MemoryReviewNote) => JSON.stringify([scope, note.key, note.version]);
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
    resolved: (note: MemoryReviewNote) => note.trust === "proposed" && resolved.has(keyOf(note)),
    dismiss(note: MemoryReviewNote) {
      setResolved((current) => new Map(current).set(keyOf(note), ""));
    },
    async confirm(notes: readonly MemoryReviewNote[]) {
      const receipt = await send({ notes });
      if (!receipt) throw new Error("Missing confirmation receipt.");
      setResolved(
        (current) =>
          new Map([...current, ...notes.map((note) => [keyOf(note), receipt.id] as const)]),
      );
      if (receipt.expiresAt > Date.now())
        setUndo((items) => [...items, { ...receipt, scope, count: notes.length }]);
    },
    restore(id: string) {
      return send({ confirmationId: id })
        .then(() =>
          setResolved((current) => new Map([...current].filter(([, receipt]) => receipt !== id))),
        )
        .finally(() => setUndo((items) => items.filter((item) => item.id !== id)));
    },
  };
}

export function MemoryNotes({
  notes,
  lockedSkills,
  proposals,
  threadId,
  expanded,
  writable,
  apply,
  retarget,
}: {
  retarget?:
    | ((note: MemoryReviewNote, scope: "project" | "workspace" | "personal") => Promise<void>)
    | undefined;
  notes: readonly MemoryReviewNote[];
  lockedSkills?: readonly string[];
  expanded: boolean;
  proposals: ReturnType<typeof useMemoryProposalReview>;
  threadId?: string | undefined;
  writable: boolean;
  apply: (note: MemoryReviewNote, action: MemoryReviewAction) => Promise<void>;
}) {
  const kindSelect = useRef<HTMLSelectElement>(null);
  const [kind, setKind] = useState("");
  const [scope, setScope] = useState("");
  // The read-only Notes section shares the queue's state but cannot act on its receipts.
  const confirmations = writable ? proposals.undo : [];
  const [undoError, setUndoError] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const matching = notes.filter(
    (note) =>
      (note.trust !== "proposed" || !proposals.resolved(note)) &&
      (!expanded || ((!kind || note.kind === kind) && (!scope || note.scope === scope))),
  );
  const shown = matching.filter((note) => note.trust === "proposed");
  const from = (note: MemoryReviewNote) =>
    note.origin?.threadId !== threadId ? note.origin?.title : undefined;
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
    <div className="grid gap-2">
      {expanded && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2 text-xs">
          <label>
            Kind{" "}
            <select
              ref={kindSelect}
              aria-label="Kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="">All kinds</option>
              <option value="feedback">Rule</option>
              <option value="reference">Fact</option>
              <option value="user">Preference</option>
              <option value="project">Project context</option>
              <option value="skill">Skill</option>
            </select>
          </label>
          <label>
            Scope{" "}
            <select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="">All scopes</option>
              <option value="workspace">Workspace</option>
              <option value="project">Project</option>
              <option value="personal">Personal</option>
            </select>
          </label>
          {(kind || scope) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setKind("");
                setScope("");
                kindSelect.current?.focus();
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ProposalCard
          notes={shown}
          from={from}
          lockedSkills={lockedSkills}
          apply={async (note, action) => {
            await apply(note, action);
            proposals.dismiss(note);
          }}
          writable={writable && !undoing}
          retarget={retarget}
          onConfirm={proposals.confirm}
        />
      )}
      {confirmations.map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm text-card-foreground"
        >
          <span role="status">Confirmed {countLabel(item.count, "note")}</span>
          <Button
            size="xs"
            variant="outline"
            disabled={undoing}
            onClick={async () => {
              setUndoing(true);
              setUndoError(false);
              try {
                await proposals.restore(item.id);
              } catch {
                setUndoError(true);
              }
              setUndoing(false);
            }}
          >
            Undo
          </Button>
        </div>
      ))}
      {undoError && <p role="alert">Could not undo this confirmation.</p>}
      {expanded && !matching.length && (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          No matching notes.
        </p>
      )}
      {expanded && matching.length > 0 && (
        <p className="px-2 text-xs text-muted-foreground" data-memory-layer-counts>
          {layerCounts(matching)}
        </p>
      )}
      {(expanded
        ? ["disputed", "pinned", "trusted", "confirmed", "stale", "archived"]
        : ["disputed"]
      ).map((trust) => {
        const group = matching.filter((note) => note.trust === trust);
        return (
          group.length > 0 && (
            <Section
              key={trust}
              title={memoryNoteCountLabel(group.length, trust)}
              attention={trust === "disputed"}
            >
              {group.map(row)}
            </Section>
          )
        );
      })}
    </div>
  );
}

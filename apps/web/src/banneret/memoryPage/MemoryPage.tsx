// Banneret Hub: the Memory page, where the person manages notes by hand: notes per layer, search,
// + New note, edit, pin and delete with Undo. It is not a review screen (review is To review). Only a
// server-verified person sees the controls that change a note. A deleted note is kept five seconds by
// the server; Undo brings it back, and after that it is gone.
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { LayerBadge, layerLabel } from "../MemoryFunnel";
import { NoteRestrictions } from "../MemoryReview";
import type { MemoryView, NewNote } from "../memoryView";
import type { MemoryReviewNote } from "@t3tools/contracts";

const LAYERS = ["project", "workspace", "personal"] as const;
const KINDS = [
  { value: "rule", label: "Rule" },
  { value: "fact", label: "Fact" },
  { value: "preference", label: "Preference" },
] as const;

const groupName = (layer: string) =>
  layer === "personal" ? "Personal · all your workspaces" : layerLabel(layer);

/** Notes grouped by where they came from, in the order they were listed. */
function bySource(notes: readonly MemoryReviewNote[]) {
  const groups = new Map<string, { id: string; label: string; rows: MemoryReviewNote[] }>();
  for (const note of notes) {
    const { id, label } = sourceGroup(note);
    const group = groups.get(id) ?? { id, label, rows: [] };
    group.rows.push(note);
    groups.set(id, group);
  }
  return [...groups.values()];
}

/** The chat a note came from, or how else it got here (added by you, imported), as a group name. */
function sourceGroup(note: MemoryReviewNote) {
  if (note.origin)
    return { id: `chat:${note.origin.threadId}`, label: `From chat · ${note.origin.title}` };
  const how = note.source.trim() || "Other";
  return { id: `source:${how}`, label: how.charAt(0).toUpperCase() + how.slice(1) };
}

/**
 * Why the server would refuse these paths, in words the person can act on. Mirrors `relativeNotePath`
 * in the server's memory store and the limits of `memory.addNote` and `memory.personalNotes`.
 */
function pathProblem(paths: readonly string[]) {
  if (paths.length > 16) return `Use at most 16 paths. You listed ${paths.length}.`;
  for (const [index, entry] of paths.entries()) {
    if (entry.length > 256)
      return `Path ${index + 1} is longer than 256 characters. Use a shorter pattern, such as src/**.`;
    const path = entry.replaceAll("\\", "/").replace(/^\.\//, "");
    if (
      !path ||
      path.startsWith("/") ||
      /[:\x00-\x1f]/u.test(path) ||
      path.split("/").includes("..")
    )
      return `“${entry}” is not a path inside the project. Use one such as src/example.ts or migrations/**.`;
  }
  return undefined;
}

/** Why the last Save did not go through; `field` says what to correct. */
interface Refusal {
  readonly field: "paths" | "note";
  readonly message: string;
}

function NewNoteDialog(props: {
  readonly open: boolean;
  readonly layers: readonly NewNote["scope"][];
  readonly onClose: () => void;
  readonly save: (note: NewNote) => Promise<void>;
  readonly onSaved: (note: NewNote) => void;
}) {
  const [scope, setScope] = useState<NewNote["scope"]>(props.layers[0] ?? "personal");
  const [kind, setKind] = useState<NewNote["kind"]>("rule");
  const [text, setText] = useState("");
  const [paths, setPaths] = useState("");
  const [status, setStatus] = useState<"editing" | "saving" | Refusal>("editing");
  const busy = status === "saving";
  const refusal = typeof status === "object" ? status : undefined;
  const refusalId = useId();
  const { layers } = props;
  async function submit() {
    const pathGlobs = paths
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean);
    const problem = pathProblem(pathGlobs);
    if (problem) {
      setStatus({ field: "paths", message: problem });
      return;
    }
    const note = {
      scope,
      kind,
      text: text.trim(),
      ...(pathGlobs.length ? { pathGlobs } : {}),
    };
    setStatus("saving");
    try {
      await props.save(note);
    } catch {
      setStatus({
        field: "note",
        message: "Could not save the note. Check it for secrets and try again.",
      });
      return;
    }
    setStatus("editing");
    setText("");
    setPaths("");
    props.onSaved(note);
    props.onClose();
  }
  /** Cancel, Escape and the close button throw the draft away. */
  function discard() {
    setScope(props.layers[0] ?? "personal");
    setKind("rule");
    setText("");
    setPaths("");
    setStatus("editing");
    props.onClose();
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open, details) => {
        if (open || busy) return;
        // A press beside the dialog is easy to make by accident, so it keeps the draft.
        if (details.reason === "outside-press") props.onClose();
        else discard();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>New note</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <fieldset className="grid gap-1">
              <legend className="font-medium">Layer</legend>
              {layers.map((layer) => (
                <label key={layer} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="memory-layer"
                    checked={scope === layer}
                    onChange={() => setScope(layer)}
                  />
                  {groupName(layer)}
                </label>
              ))}
              {scope === "personal" && (
                <span className="text-muted-foreground text-xs">
                  Applies in all your workspaces. Stays on your own machines.
                </span>
              )}
            </fieldset>
            <label className="grid gap-1">
              Note
              <textarea
                className="min-h-20 rounded border p-2"
                maxLength={4096}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <fieldset className="flex flex-wrap gap-3">
              <legend className="font-medium">Kind</legend>
              {KINDS.map((option) => (
                <label key={option.value} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="memory-kind"
                    checked={kind === option.value}
                    onChange={() => setKind(option.value)}
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            <label className="grid gap-1">
              Only when touching these paths (optional, comma separated)
              <input
                className="rounded border p-2"
                aria-invalid={refusal?.field === "paths"}
                aria-describedby={refusal?.field === "paths" ? refusalId : undefined}
                value={paths}
                onChange={(event) => setPaths(event.target.value)}
                placeholder="migrations/**"
              />
            </label>
            {refusal && (
              <p id={refusalId} role="alert" className="[overflow-wrap:anywhere]">
                {refusal.message}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={discard}>
            Cancel
          </Button>
          <Button disabled={busy || !text.trim()} onClick={() => void submit()}>
            Save note
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Row(props: {
  readonly note: MemoryReviewNote;
  readonly writable: boolean;
  readonly apply: MemoryView["apply"];
  readonly remove: () => void;
  readonly busy: boolean;
  readonly extra: ReactNode;
  /** Set on a note about the person that sits in a company workspace. */
  readonly toPersonal: (() => Promise<void>) | undefined;
}) {
  const { note } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const [failed, setFailed] = useState(false);
  async function run(action: Parameters<MemoryView["apply"]>[1]) {
    setFailed(false);
    try {
      await props.apply(note, action);
      setEditing(false);
    } catch {
      setFailed(true);
    }
  }
  async function move() {
    setFailed(false);
    try {
      await props.toPersonal?.();
    } catch {
      setFailed(true);
    }
  }
  return (
    <li className="grid min-w-0 gap-1 py-2 text-sm" data-memory-row={note.key}>
      {editing ? (
        <textarea
          aria-label="Note text"
          className="w-full rounded border p-2"
          maxLength={4096}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      ) : (
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
      )}
      <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs [overflow-wrap:anywhere]">
        <LayerBadge scope={note.scope} />
        <span>{note.kind}</span>
        <span>· {note.trust}</span>
        <span>· {note.source}</span>
      </p>
      <NoteRestrictions note={note} />
      {props.extra}
      {props.writable && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {editing ? (
            <>
              <Button
                size="xs"
                disabled={!draft.trim()}
                onClick={() => void run({ kind: "edit", text: draft.trim() })}
              >
                Save
              </Button>
              <Button size="xs" variant="outline" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                size="xs"
                variant="outline"
                aria-label={`${note.trust === "pinned" ? "Unpin" : "Pin"} ${note.key}`}
                onClick={() => void run({ kind: note.trust === "pinned" ? "unpin" : "pin" })}
              >
                {note.trust === "pinned" ? "Unpin" : "Pin"}
              </Button>
              <Button
                size="xs"
                variant="outline"
                aria-label={`Edit ${note.key}`}
                onClick={() => {
                  setDraft(note.text);
                  setEditing(true);
                }}
              >
                Edit
              </Button>
              {props.toPersonal && (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={`Move ${note.key} to Personal`}
                  onClick={() => void move()}
                >
                  Move to Personal
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={props.busy}
                aria-label={`Delete ${note.key}`}
                onClick={props.remove}
              >
                Delete
              </Button>
            </>
          )}
        </div>
      )}
      {failed && (
        <p role="alert">Could not save. The note may have changed; reload and try again.</p>
      )}
    </li>
  );
}

/** What Undo offers right after a delete, and for how long. */
interface Deleted {
  readonly undoId: string;
  readonly expiresAt: number;
  readonly text: string;
}

export function MemoryPage(props: {
  readonly view: Pick<
    MemoryView,
    "notes" | "chat" | "error" | "writable" | "apply" | "add" | "remove" | "undo"
  > &
    Partial<Pick<MemoryView, "counts" | "toPersonal" | "fromPersonal" | "off">>;
  readonly layers?: readonly NewNote["scope"][];
  readonly title?: string;
  readonly back?: (() => void) | undefined;
  /** Buttons beside New note. */
  readonly actions?: ReactNode;
  /** What else there is to say under a note. */
  readonly noteExtra?: (note: MemoryReviewNote) => ReactNode;
}) {
  const { view, layers = LAYERS } = props;
  const [query, setQuery] = useState("");
  const [layer, setLayer] = useState("");
  const [groupBy, setGroupBy] = useState<"layer" | "source">("layer");
  const [adding, setAdding] = useState(false);
  const [deleted, setDeleted] = useState<Deleted>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- end the Undo offer against the browser clock
  useEffect(() => {
    if (!deleted) return;
    const timer = window.setTimeout(
      () => setDeleted(undefined),
      Math.min(5000, Math.max(0, deleted.expiresAt - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [deleted]);
  // Once the card offering the move is answered, a note about the person can still be moved here.
  const promote = view.counts?.promote;
  const movable = new Set(promote && !promote.offer ? promote.notes.map((note) => note.key) : []);
  async function toPersonal(note: MemoryReviewNote) {
    await view.toPersonal?.(note);
    const id = toastManager.add({
      type: "success",
      title: "Note moved to Personal.",
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(id);
          view
            .fromPersonal?.(note.key)
            .catch(() => toastManager.add({ type: "error", title: "The note stays in Personal." }));
        },
      },
    });
  }
  // A page lists notes that are settled; proposals wait in To review.
  const settled = view.notes.filter((note) => note.trust !== "proposed");
  const shown = settled.filter(
    (note) =>
      (!layer || note.scope === layer) &&
      (note.key + " " + note.text).toLowerCase().includes(query.toLowerCase()),
  );
  const counts = new Map<string, number>();
  for (const note of settled) counts.set(note.scope, (counts.get(note.scope) ?? 0) + 1);
  const empty = !settled.length && !view.chat;
  const showChat =
    groupBy === "layer" &&
    !layer &&
    !!view.chat &&
    (!query || view.chat.toLowerCase().includes(query.toLowerCase()));
  const groups =
    groupBy === "layer"
      ? layers
          .filter((option) => !layer || option === layer)
          .map((option) => ({
            id: option as string,
            label: groupName(option),
            rows: shown.filter((note) => note.scope === option),
          }))
          .filter((group) => group.rows.length)
      : bySource(shown);
  /** A new note must not land out of sight: lift only the filters that would hide it. */
  function reveal(note: NewNote) {
    if (layer && layer !== note.scope) setLayer("");
    if (!note.text.toLowerCase().includes(query.toLowerCase())) setQuery("");
  }
  async function remove(note: MemoryReviewNote) {
    setBusy(true);
    setError(false);
    try {
      const receipt = await view.remove(note);
      setDeleted({ ...receipt, text: note.text });
    } catch {
      setError(true);
    }
    setBusy(false);
  }
  return (
    <div data-memory-page className="grid min-w-0 gap-3 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {props.back && (
          <Button size="xs" variant="outline" onClick={props.back}>
            <ArrowLeftIcon aria-hidden className="size-3" />
            Back
          </Button>
        )}
        <h2 className="font-semibold">{props.title ?? "Memory page"}</h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {props.actions}
          {view.writable && (
            <Button size="xs" onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden className="size-3" />
              New note
            </Button>
          )}
        </div>
      </div>
      {!empty && (
        <div className="flex flex-wrap gap-2">
          <input
            type="search"
            aria-label="Search notes"
            placeholder="Search notes"
            className="min-w-0 flex-1 basis-40 rounded border px-2 py-1"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {layers.length > 1 && (
            <select
              aria-label="Layer"
              className="rounded border px-2 py-1"
              value={layer}
              onChange={(event) => setLayer(event.target.value)}
            >
              <option value="">All layers ({settled.length})</option>
              {layers.map((option) => (
                <option key={option} value={option}>
                  {groupName(option)} ({counts.get(option) ?? 0})
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {view.error && <p role="alert">{view.off ?? "Could not load notes."}</p>}
      {error && <p role="alert">Could not delete the note. It may have changed.</p>}
      {!empty && (
        <div
          role="radiogroup"
          aria-label="Group by"
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <span className="text-muted-foreground">Group by</span>
          {(["layer", "source"] as const).map((by) => (
            <Button
              key={by}
              size="xs"
              variant={groupBy === by ? "default" : "outline"}
              role="radio"
              aria-checked={groupBy === by}
              onClick={() => setGroupBy(by)}
            >
              {by === "layer" ? "Layer" : "Source chat"}
            </Button>
          ))}
        </div>
      )}
      {showChat && (
        <section
          aria-label="This chat"
          data-memory-chat
          className="min-w-0 rounded-lg border bg-card p-3"
        >
          <h3 className="font-medium">
            This chat <span className="text-muted-foreground text-xs">1</span>
          </h3>
          <p className="text-muted-foreground text-xs">Read-only: written by memory.</p>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{view.chat}</p>
        </section>
      )}
      {groups.map((group) => (
        <section
          key={group.id}
          aria-label={group.label}
          className="min-w-0 rounded-lg border bg-card p-3"
        >
          <h3 className="font-medium">
            {group.label} <span className="text-muted-foreground text-xs">{group.rows.length}</span>
          </h3>
          {group.id === "personal" && (
            <p className="text-muted-foreground text-xs">Stays on your own machines.</p>
          )}
          <ul className="mt-1 min-w-0 divide-y">
            {group.rows.map((note) => (
              <Row
                key={note.key + ":" + note.version}
                note={note}
                writable={view.writable}
                apply={view.apply}
                busy={busy}
                remove={() => void remove(note)}
                extra={props.noteExtra?.(note)}
                toPersonal={
                  note.scope !== "personal" && movable.has(note.key)
                    ? () => toPersonal(note)
                    : undefined
                }
              />
            ))}
          </ul>
        </section>
      ))}
      {!shown.length && !showChat && !view.error && (
        <p className="text-muted-foreground" role="status">
          {!empty
            ? "No matching notes."
            : view.notes.length
              ? "Confirm proposed notes to see them here."
              : "No saved notes yet."}
        </p>
      )}
      {deleted && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">Deleted a note.</span>
          <Button
            size="xs"
            variant="outline"
            onClick={async () => {
              try {
                await view.undo(deleted.undoId);
              } catch {
                setError(true);
              }
              setDeleted(undefined);
            }}
          >
            Undo
          </Button>
        </div>
      )}
      <NewNoteDialog
        open={adding}
        layers={layers}
        onClose={() => setAdding(false)}
        save={view.add}
        onSaved={reveal}
      />
    </div>
  );
}

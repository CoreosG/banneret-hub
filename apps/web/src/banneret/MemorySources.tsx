// Banneret Hub: memory and the agents' own files. A note an agent already has in its files can be
// skipped for that agent, notes can be imported from a file, and an imported note says when its
// source changes. The app only reads those files. MemoryFiles wires it.
import { LinkIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { Switch } from "../components/ui/switch";
import { DiffLines } from "./ui/DiffLines";

const SKIP = "Skip notes an agent already has";

/** At the top of the Memory page, beside the notes it affects. Off by default. */
export function SkipKnownNotesSetting({
  checked,
  onCheckedChange,
}: {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <SettingsSection title={SKIP} hideTitle>
      <SettingsRow
        title={SKIP}
        description="If a note is already in Claude's or Codex's own files, don't send it to that agent again. For this computer."
        control={<Switch checked={checked} aria-label={SKIP} onCheckedChange={onCheckedChange} />}
      />
    </SettingsSection>
  );
}

/** Under a note that also lives in one agent's own file. */
export function NoteAlsoIn({
  agent,
  place,
  others,
  sentAnyway,
  onSendAnyway,
  onStopSending,
}: {
  /** The agent whose own file holds the note. */
  readonly agent: string;
  readonly place: string;
  /** The agents with files that get it regardless; empty when each of them has it too. */
  readonly others: string;
  readonly sentAnyway: boolean;
  readonly onSendAnyway: () => void;
  readonly onStopSending: () => void;
}) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
      <span>
        Also in: {agent} · {place}
      </span>
      <span>
        · Sent to:{" "}
        {sentAnyway
          ? `${agent} and ${others || "other agents"}`
          : `${others || "other agents"} only`}
      </span>
      <Button
        size="xs"
        variant={sentAnyway ? "link" : "outline"}
        onClick={sentAnyway ? onStopSending : onSendAnyway}
      >
        {sentAnyway ? `Stop sending to ${agent}` : "Send anyway"}
      </Button>
    </p>
  );
}

/** Under an imported note: the line it came from, or that the line is gone. */
export function NoteSourceLink({
  file,
  line,
  missing = false,
  onUnlink,
}: {
  readonly file: string;
  readonly line: number;
  readonly missing?: boolean;
  readonly onUnlink: () => void;
}) {
  return missing ? (
    <p className="flex flex-wrap items-center gap-2 text-warning text-xs">
      <TriangleAlertIcon className="size-3.5" aria-hidden />
      No longer in {file}. Your note is kept.
      <Button size="xs" variant="outline" onClick={onUnlink}>
        Unlink
      </Button>
    </p>
  ) : (
    <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
      <LinkIcon className="size-3.5" aria-hidden />
      From {file} line {line}
    </p>
  );
}

/** On the note itself when the line it came from now says something else. */
export function NoteSourceChanged({
  file,
  before,
  after,
  onUseNew,
  onKeep,
}: {
  readonly file: string;
  readonly before: string;
  readonly after: string;
  readonly onUseNew: () => void;
  readonly onKeep: () => void;
}) {
  return (
    <section
      aria-label={`${file} changed`}
      className="flex flex-col gap-2 rounded-lg border border-warning/40 p-3"
    >
      <h4 className="flex flex-wrap items-center gap-2 font-medium text-sm">
        <TriangleAlertIcon className="size-4 text-warning" aria-hidden />
        {file} now says something else
        <Badge variant="warning">Source changed</Badge>
      </h4>
      <DiffLines lines={[`- ${before}`, `+ ${after}`]} />
      <div className="flex flex-wrap gap-2">
        <Button size="xs" onClick={onUseNew}>
          Use new wording
        </Button>
        <Button size="xs" variant="outline" onClick={onKeep}>
          Keep mine and unlink
        </Button>
      </div>
    </section>
  );
}

export interface MemoryFile {
  readonly id: string;
  readonly name: string;
  readonly agent: string;
  /** Whose file it is, and where its notes would go. */
  readonly where: string;
}

export function ImportMemoryFileDialog({
  open,
  loading,
  picker,
  files,
  selected,
  onSelect,
  onCancel,
  onPreview,
}: {
  readonly open: boolean;
  readonly loading?: boolean;
  /** Chooses another project to take the files from. */
  readonly picker?: ReactNode;
  readonly files: ReadonlyArray<MemoryFile>;
  readonly selected: string;
  readonly onSelect: (id: string) => void;
  readonly onCancel: () => void;
  readonly onPreview: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import from a file</DialogTitle>
          <DialogDescription>
            Each note stays linked to the line it came from. The file isn't changed.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {picker ? <div className="mb-3">{picker}</div> : null}
          {files.length === 0 ? (
            <p className="text-muted-foreground text-sm">No agent files here.</p>
          ) : null}
          <RadioGroup
            aria-label="File to import"
            value={selected}
            onValueChange={(value) => onSelect(value as string)}
          >
            {files.map((file) => (
              <label
                key={file.id}
                className="flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm"
              >
                <Radio disabled={loading} className="mt-0.5" value={file.id} />
                <span className="flex flex-col">
                  <span className="font-medium">{file.name}</span>
                  <span className="text-muted-foreground text-xs">
                    {file.agent} · {file.where}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={loading || !selected} onClick={onPreview}>
            {loading ? "Loading…" : "Preview"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export interface ImportLine {
  readonly line: number;
  readonly text: string;
  readonly picked: boolean;
  readonly alreadyImported?: boolean;
}

/** The lines of one file. "secret" reads nothing; "stale" imports nothing until reloaded. */
export function ImportMemoryPreviewDialog({
  open,
  loading,
  saving,
  file,
  state,
  lines,
  leftOut,
  onToggle,
  onCancel,
  onImport,
  onReload,
  onChooseAnother,
}: {
  readonly open: boolean;
  readonly loading?: boolean;
  readonly saving?: boolean;
  readonly file: string;
  readonly state: "ready" | "stale" | "secret";
  readonly lines: ReadonlyArray<ImportLine>;
  /** Lines too long to be a note, or that look like secrets. */
  readonly leftOut: number;
  readonly onToggle: (line: number) => void;
  readonly onCancel: () => void;
  readonly onImport: () => void;
  readonly onReload: () => void;
  readonly onChooseAnother: () => void;
}) {
  const count = lines.filter((item) => item.picked && !item.alreadyImported).length;
  return (
    <Dialog open={open} onOpenChange={(next) => (next || saving ? undefined : onCancel())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import from {file}</DialogTitle>
          {state === "secret" ? null : (
            <DialogDescription>
              Pick the lines to bring in. You confirm each one in review.
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          {state === "secret" ? (
            <Alert variant="error">
              <TriangleAlertIcon />
              <AlertTitle>This file looks like it holds a secret</AlertTitle>
              <AlertDescription>
                Nothing from it was read in or saved. Remove the secret from the file, then try
                again.
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col gap-3">
              {state === "stale" ? (
                <Alert variant="warning">
                  <TriangleAlertIcon />
                  <AlertTitle>The file changed while you were choosing</AlertTitle>
                  <AlertDescription>
                    Nothing was imported. Look at the new version.
                  </AlertDescription>
                  <AlertAction>
                    <Button size="xs" variant="outline" disabled={loading} onClick={onReload}>
                      Reload
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
              <ul className={`divide-y rounded-lg border ${state === "stale" ? "opacity-50" : ""}`}>
                {lines.map((item) => (
                  <li key={item.line}>
                    <label className="flex items-start gap-2.5 px-3 py-2.5 text-sm">
                      <Checkbox
                        className="mt-0.5"
                        checked={item.picked || item.alreadyImported === true}
                        disabled={saving || item.alreadyImported === true || state === "stale"}
                        onCheckedChange={() => onToggle(item.line)}
                      />
                      <span className="flex flex-col">
                        <span>{item.text}</span>
                        <span className="text-muted-foreground text-xs">
                          Line {item.line}
                          {item.alreadyImported ? " · already imported" : ""}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-xs">
                {leftOut} lines left out: too long, or they look like secrets.
              </p>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          {state === "secret" ? (
            <>
              <Button size="sm" variant="outline" onClick={onChooseAnother}>
                Choose another file
              </Button>
              <Button size="sm" disabled={saving} onClick={onCancel}>
                Close
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" disabled={saving} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={saving || state === "stale" || count === 0}
                onClick={onImport}
              >
                {saving ? "Importing…" : `Import ${count} ${count === 1 ? "note" : "notes"}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function importedNotesToast(count: number, onReview: () => void, skipped = 0) {
  return {
    type: "success" as const,
    title: `${count} ${count === 1 ? "note" : "notes"} sent to review`,
    description: skipped
      ? skipped === 1
        ? "Skipped one duplicate line."
        : `Skipped ${skipped} duplicate lines.`
      : count === 1
        ? "Confirm the note before agents use it."
        : "Confirm the notes before agents use them.",
    timeout: 0,
    actionProps: { children: "Review", onClick: onReview },
  };
}

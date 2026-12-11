// Banneret Hub: keeping a person's instructions in AGENTS.md, with their other agents' files pointing
// to it. They preview every change, the originals are backed up, and a file edited later is never
// overwritten. Off until switched on, on each computer. Not wired yet.
import { CheckIcon, TriangleAlertIcon } from "lucide-react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Switch } from "../components/ui/switch";
import { DiffLines } from "./ui/DiffLines";

/** "edited": applied, and one of the pointer files was changed since. */
export type InstructionsStatus = "off" | "applied" | "edited" | "undone";

export function InstructionsSection({
  status,
  referenceOnly,
  onPreview,
  onUndo,
  onReferenceOnlyChange,
}: {
  readonly status: InstructionsStatus;
  /** Nothing may be written on this computer. */
  readonly referenceOnly: boolean;
  readonly onPreview: () => void;
  readonly onUndo: () => void;
  readonly onReferenceOnlyChange: (value: boolean) => void;
}) {
  const applied = status === "applied" || status === "edited";
  return (
    <SettingsSection title="Instructions">
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            Use one instructions file
            {status === "applied" ? (
              <Badge variant="success">
                <CheckIcon />
                Applied
              </Badge>
            ) : status === "edited" ? (
              <Badge variant="warning">
                <TriangleAlertIcon />
                Needs you
              </Badge>
            ) : (
              <Badge variant="outline">{status === "undone" ? "Undone" : "Off"}</Badge>
            )}
          </span>
        }
        description={
          applied
            ? "AGENTS.md is the one place to edit. Claude's file points to it."
            : status === "undone"
              ? "Your original files are back."
              : "Keep your instructions in AGENTS.md and point your other agents to it. Nothing is written until you apply."
        }
        status={
          referenceOnly ? (
            <span className="text-warning-foreground">
              This computer is marked reference only, so nothing can be written to it.
            </span>
          ) : undefined
        }
        control={
          applied ? (
            <Button size="sm" variant="outline" onClick={onUndo}>
              Undo…
            </Button>
          ) : (
            <Button size="sm" disabled={referenceOnly} onClick={onPreview}>
              Preview changes
            </Button>
          )
        }
      />
      <SettingsRow
        title="Reference only"
        description="Never write instruction files on this computer."
        control={
          <Switch
            aria-label="Reference only"
            checked={referenceOnly}
            disabled={applied}
            onCheckedChange={onReferenceOnlyChange}
          />
        }
      />
    </SettingsSection>
  );
}

export function InstructionBackups({
  backups,
  onView,
}: {
  readonly backups: ReadonlyArray<{ readonly file: string; readonly saved: string }>;
  readonly onView: (file: string) => void;
}) {
  return (
    <SettingsSection title="Backups" description="Your originals, kept for 30 days.">
      {backups.map((backup) => (
        <SettingsRow
          key={backup.file}
          title={backup.file}
          description={backup.saved}
          control={
            <Button size="xs" variant="ghost" onClick={() => onView(backup.file)}>
              View
            </Button>
          }
        />
      ))}
    </SettingsSection>
  );
}

/** A pointer file the person wrote in after applying. Their line stays until they choose. */
export function InstructionsEditedCard({
  file,
  added,
  onMove,
  onKeep,
  onDiscard,
}: {
  readonly file: string;
  readonly added: string;
  readonly onMove: () => void;
  readonly onKeep: () => void;
  readonly onDiscard: () => void;
}) {
  return (
    <section
      aria-label={`${file} was edited`}
      className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-card p-4"
    >
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <TriangleAlertIcon className="size-4 text-warning" aria-hidden />
        {file} was edited
      </h3>
      <p className="text-muted-foreground text-sm">
        It should only point to AGENTS.md. Your new line is safe until you choose.
      </p>
      <DiffLines title={file} lines={["  @AGENTS.md", `+ ${added}`]} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onMove}>
          Move to AGENTS.md
        </Button>
        <Button size="sm" variant="outline" onClick={onKeep}>
          Keep for Claude only
        </Button>
        <Button size="sm" variant="destructive-outline" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </section>
  );
}

export function InstructionsFailedAlert({
  file,
  onPreviewAgain,
}: {
  readonly file: string;
  readonly onPreviewAgain: () => void;
}) {
  return (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>Couldn't write {file}</AlertTitle>
      <AlertDescription>
        Nothing was changed. Check that the file can be edited, then preview again.
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onPreviewAgain}>
          Preview again
        </Button>
      </AlertAction>
    </Alert>
  );
}

export interface InstructionsPreview {
  /** The merge in plain groups, shown above the file changes. */
  readonly groups: ReadonlyArray<{ readonly title: string; readonly lines: ReadonlyArray<string> }>;
  readonly files: ReadonlyArray<{ readonly title: string; readonly diff: ReadonlyArray<string> }>;
}

export function InstructionsPreviewDialog({
  open,
  preview,
  onCancel,
  onApply,
}: {
  readonly open: boolean;
  readonly preview: InstructionsPreview;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Preview changes</DialogTitle>
          <DialogDescription>
            2 files change. Originals are saved first. Files in your projects are not touched.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <h4 className="font-medium text-sm">Your Claude file, sorted</h4>
            <div className="divide-y rounded-lg border">
              {preview.groups.map((group) => (
                <div key={group.title} className="flex flex-col gap-1 px-3 py-2.5">
                  <h5 className="flex items-center gap-2 font-medium text-sm">
                    {group.title}
                    <Badge variant="secondary">{group.lines.length}</Badge>
                  </h5>
                  {group.lines.map((line) => (
                    <p key={line} className="text-muted-foreground text-xs">
                      {line}
                    </p>
                  ))}
                </div>
              ))}
            </div>
            {preview.files.map((file) => (
              <DiffLines key={file.title} title={file.title} lines={file.diff} />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onApply}>Apply</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function UndoInstructionsDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Undo instructions changes?</AlertDialogTitle>
          <AlertDialogDescription>
            AGENTS.md and CLAUDE.md go back to exactly how they were before you applied.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={onConfirm}>Undo</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

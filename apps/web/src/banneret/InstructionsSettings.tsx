// Banneret Hub: keeping a person's instructions in AGENTS.md, with their other agents' files pointing
// to it. They preview every change, the originals are backed up, and a file edited later is never
// overwritten. Off until switched on, on each computer. A project's own files have a card of their
// own. InstructionsGroup.tsx wires these.
import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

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
import { followers, named } from "./instructions.logic";
import { DiffLines } from "./ui/DiffLines";

/** "edited": applied, and one of the pointer files was changed since. */
export type InstructionsStatus = "off" | "applied" | "edited" | "undone";

function StatusBadge({ status }: { readonly status: InstructionsStatus }) {
  if (status === "applied")
    return (
      <Badge variant="success">
        <CheckIcon />
        Applied
      </Badge>
    );
  if (status === "edited")
    return (
      <Badge variant="warning">
        <TriangleAlertIcon />
        Needs you
      </Badge>
    );
  return <Badge variant="outline">{status === "undone" ? "Undone" : "Off"}</Badge>;
}

const referenceOnlyNote = (
  <span className="text-warning-foreground">
    This computer is marked reference only, so nothing can be written to it.
  </span>
);

export function InstructionsSection({
  status,
  agents,
  referenceOnly,
  canUndo = true,
  disabled = false,
  machine,
  keepInStep,
  onPreview,
  onUndo,
  onKeepInStepChange,
  onReferenceOnlyChange,
}: {
  readonly status: InstructionsStatus;
  /** The agents whose files follow AGENTS.md. */
  readonly agents: ReadonlyArray<string>;
  /** False once the saved originals are too old to restore. */
  readonly canUndo?: boolean;
  readonly disabled?: boolean;
  /** The computer's name, when more than one is connected. */
  readonly machine?: string;
  /** Nothing may be written on this computer. */
  readonly referenceOnly: boolean;
  /** Copies of AGENTS.md are updated by themselves. */
  readonly keepInStep: boolean;
  readonly onPreview: () => void;
  readonly onUndo: () => void;
  readonly onKeepInStepChange: (value: boolean) => void;
  readonly onReferenceOnlyChange: (value: boolean) => void;
}) {
  const applied = status === "applied" || status === "edited";
  return (
    <SettingsSection title={machine ? `Instructions · ${machine}` : "Instructions"}>
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            Use one instructions file
            <StatusBadge status={status} />
          </span>
        }
        description={
          applied
            ? `AGENTS.md is the one place to edit. ${followers(agents)}`
            : status === "undone"
              ? "Your original files are back."
              : "Keep your instructions in AGENTS.md and point your other agents to it. Nothing is written until you apply."
        }
        status={referenceOnly ? referenceOnlyNote : undefined}
        control={
          applied && canUndo ? (
            <Button size="sm" variant="outline" disabled={disabled} onClick={onUndo}>
              Undo…
            </Button>
          ) : (
            <Button size="sm" disabled={disabled || referenceOnly} onClick={onPreview}>
              Preview changes
            </Button>
          )
        }
      />
      {applied ? (
        <SettingsRow
          title="Keep in step automatically"
          description="When AGENTS.md changes, even by an agent's edit, copy it to the agents that can't import it. A file you edited waits for you."
          control={
            <Switch
              aria-label="Keep in step automatically"
              checked={keepInStep}
              disabled={disabled || referenceOnly}
              onCheckedChange={onKeepInStepChange}
            />
          }
        />
      ) : null}
      <SettingsRow
        title="Reference only"
        description="Never write instruction files on this computer."
        control={
          <Switch
            aria-label="Reference only"
            checked={referenceOnly}
            disabled={disabled || applied}
            onCheckedChange={onReferenceOnlyChange}
          />
        }
      />
    </SettingsSection>
  );
}

/** The project card: its heading and the choice of project, with `children` for the chosen one. */
export function ProjectPicker({
  machine,
  picker,
  children,
}: {
  readonly machine?: string | undefined;
  readonly picker: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <SettingsSection
      title={machine ? `Project instructions · ${machine}` : "Project instructions"}
      description="A project's instruction files, folder by folder. The Hub never writes one that git tracks."
    >
      <SettingsRow title="Project" control={picker} />
      {children}
    </SettingsSection>
  );
}

/** The same merge for the files in one project's folders. Never done without the person asking. */
export function ProjectInstructionsSection({
  status,
  agents,
  referenceOnly,
  canUndo = true,
  disabled = false,
  machine,
  picker,
  onPreview,
  onUndo,
}: {
  readonly status: InstructionsStatus;
  /** The agents whose project files follow AGENTS.md, or would after applying. */
  readonly agents: ReadonlyArray<string>;
  readonly referenceOnly: boolean;
  readonly canUndo?: boolean;
  readonly disabled?: boolean;
  readonly machine?: string;
  /** Chooses the project. */
  readonly picker: ReactNode;
  readonly onPreview: () => void;
  readonly onUndo: () => void;
}) {
  const applied = status === "applied" || status === "edited";
  const nothing = !applied && agents.length === 0;
  return (
    <ProjectPicker machine={machine} picker={picker}>
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            Use one instructions file here
            {nothing ? null : <StatusBadge status={status} />}
          </span>
        }
        description={
          applied
            ? `Each folder's AGENTS.md is the one place to edit. ${followers(agents)}`
            : nothing
              ? "Nothing to merge: your agents have no separate instructions file in this project."
              : status === "undone"
                ? "The original files are back."
                : "Keep each folder's instructions in its AGENTS.md and point your other agents' files to it. Preview first: nothing changes until you choose."
        }
        status={referenceOnly ? referenceOnlyNote : undefined}
        control={
          applied && canUndo ? (
            <Button size="sm" variant="outline" disabled={disabled} onClick={onUndo}>
              Undo…
            </Button>
          ) : (
            <Button size="sm" disabled={disabled || referenceOnly || nothing} onClick={onPreview}>
              Preview changes
            </Button>
          )
        }
      />
    </ProjectPicker>
  );
}

export function InstructionBackups({
  backups,
  onView,
}: {
  readonly backups: ReadonlyArray<{
    readonly id: string;
    readonly file: string;
    readonly saved: string;
  }>;
  readonly onView: (id: string) => void;
}) {
  return (
    <SettingsSection title="Backups" description="Your originals, kept for 30 days.">
      {backups.map((backup) => (
        <SettingsRow
          key={backup.id}
          title={backup.file}
          description={backup.saved}
          control={
            <Button size="xs" variant="ghost" onClick={() => onView(backup.id)}>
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
  agent,
  added,
  copy = false,
  disabled = false,
  onMove,
  onKeep,
  onDiscard,
}: {
  readonly file: string;
  readonly agent: string;
  /** The lines the person added; empty when they only took some out. */
  readonly added: string;
  /** The file holds a copy of AGENTS.md instead of pointing to it. */
  readonly copy?: boolean;
  readonly disabled?: boolean;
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
        {copy ? "Its copy of AGENTS.md was changed." : "It should only point to AGENTS.md."}{" "}
        {added
          ? "Your new line is safe until you choose."
          : "Nothing is rewritten until you choose."}
      </p>
      <DiffLines
        title={file}
        lines={[
          ...(copy ? [] : ["  @AGENTS.md"]),
          ...(added ? added.split("\n").map((line) => `+ ${line}`) : []),
        ]}
      />
      <div className="flex flex-wrap gap-2">
        {added ? (
          <>
            <Button size="sm" disabled={disabled} onClick={onMove}>
              Move to AGENTS.md
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={onKeep}>
              Keep for {agent} only
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="destructive-outline" disabled={disabled} onClick={onDiscard}>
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
  /** How many files change, and that originals are saved. */
  readonly summary: string;
  /** The heading over the groups; left out when no file's text is merged. */
  readonly sorted?: string;
  /** The merge in plain groups, shown above the file changes. */
  readonly groups: ReadonlyArray<{ readonly title: string; readonly lines: ReadonlyArray<string> }>;
  readonly files: ReadonlyArray<{ readonly title: string; readonly diff: ReadonlyArray<string> }>;
  /** Files that are left alone, and why. */
  readonly notes?: ReadonlyArray<string>;
}

export function InstructionsPreviewDialog({
  open,
  preview,
  applying = false,
  handOver,
  onCancel,
  onApply,
}: {
  readonly open: boolean;
  readonly preview: InstructionsPreview;
  readonly applying?: boolean;
  /** For a merge the Hub does not write itself: these stand in place of Apply. */
  readonly handOver?:
    | { readonly copied: boolean; readonly onCopy: () => void; readonly onAsk: () => void }
    | undefined;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Preview changes</DialogTitle>
          <DialogDescription>{preview.summary}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {preview.sorted ? <h4 className="font-medium text-sm">{preview.sorted}</h4> : null}
            {preview.groups.length ? (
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
            ) : null}
            {preview.files.map((file) => (
              <DiffLines key={file.title} title={file.title} lines={file.diff} />
            ))}
            {preview.notes?.map((note) => (
              <p key={note} className="text-muted-foreground text-xs">
                {note}
              </p>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          {handOver ? (
            <>
              <Button variant="outline" onClick={handOver.onCopy}>
                {handOver.copied ? "Copied" : "Copy merged text"}
              </Button>
              <Button onClick={handOver.onAsk}>Ask an agent to apply</Button>
            </>
          ) : (
            <Button disabled={applying} onClick={onApply}>
              Apply
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function UndoInstructionsDialog({
  open,
  files,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  /** The files that go back. */
  readonly files: ReadonlyArray<string>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Undo instructions changes?</AlertDialogTitle>
          <AlertDialogDescription>
            {files.length === 0
              ? "The files that were added are removed."
              : `${named(files)} ${files.length === 1 ? "goes back to exactly how it was" : "go back to exactly how they were"} before you applied.`}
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

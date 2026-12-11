// Banneret Hub: removing a seat from a shared machine, on Offer a machine. The app shows what removal
// will do and the command to run there; it does not run it, since that needs administrator rights on
// that machine. Props-driven; SeatRemovalControls.tsx wires it.
import {
  ClockIcon,
  CopyIcon,
  FolderIcon,
  LinkIcon,
  LockIcon,
  PowerIcon,
  TriangleAlertIcon,
  XIcon,
  CircleCheckIcon,
  type LucideIcon,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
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
import { QuietLine } from "./ui/QuietLine";
import { Section } from "./ui/Section";

export interface Seat {
  readonly number: number;
  readonly detail: string;
  readonly removing?: boolean;
}

export function SeatList({
  host,
  seats,
  onRemove,
  onShowCommand,
}: {
  readonly host: string;
  readonly seats: ReadonlyArray<Seat>;
  readonly onRemove: (seat: number) => void;
  readonly onShowCommand: (seat: number) => void;
}) {
  return (
    <Section title={`${host} · seats`} count={seats.length}>
      {seats.length === 0 ? (
        <QuietLine fact="Seats show up here when you approve a request." />
      ) : (
        <ul>
          {seats.map((seat) => (
            <li
              key={seat.number}
              className="flex items-center justify-between gap-3 px-3 py-2.5 not-last:border-b"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-2 font-medium text-sm">
                  Seat {seat.number}
                  {seat.removing ? (
                    <Badge variant="info">
                      <ClockIcon />
                      Removing
                    </Badge>
                  ) : (
                    <Badge variant="success">Active</Badge>
                  )}
                </span>
                <span className="text-muted-foreground text-xs">{seat.detail}</span>
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => (seat.removing ? onShowCommand : onRemove)(seat.number)}
              >
                {seat.removing ? "Show command" : "Remove…"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function SeatRemovedAlert({
  seat,
  deletedFiles = false,
  onProblem,
}: {
  readonly seat: number;
  readonly deletedFiles?: boolean;
  /** The command can still fail after the seat leaves the list: it leaves the company last. */
  readonly onProblem?: () => void;
}) {
  return (
    <Alert variant="success">
      <CircleCheckIcon />
      <AlertTitle>Seat {seat} removed</AlertTitle>
      <AlertDescription>
        {deletedFiles
          ? "The command deletes its files last."
          : "Its files are kept on the machine."}{" "}
        Its place is free for a new seat.
        {onProblem ? (
          <>
            {" "}
            <button type="button" className="underline underline-offset-2" onClick={onProblem}>
              The command said it couldn't leave the company
            </button>
          </>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function Step({ icon: Icon, text, danger }: { icon: LucideIcon; text: string; danger?: boolean }) {
  return (
    <li className={`flex items-start gap-2 ${danger ? "text-destructive-foreground" : ""}`}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      {text}
    </li>
  );
}

export function RemoveSeatPreviewDialog({
  open,
  seat,
  host,
  company,
  sandboxes,
  deleteFiles,
  onDeleteFilesChange,
  onCancel,
  onContinue,
}: {
  readonly open: boolean;
  readonly seat: number;
  readonly host: string;
  readonly company: string;
  readonly sandboxes: number;
  /** A separate choice: removal keeps the files unless this is ticked. */
  readonly deleteFiles: boolean;
  readonly onDeleteFilesChange: (value: boolean) => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Remove seat {seat} from {host}?
          </DialogTitle>
          <DialogDescription>Preview. Nothing has changed yet.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm">
            <ul className="flex flex-col gap-2">
              <Step
                icon={XIcon}
                text={`Ends its ${sandboxes} running ${sandboxes === 1 ? "sandbox" : "sandboxes"}`}
              />
              <Step icon={PowerIcon} text="Stops the seat's service" />
              <Step icon={LockIcon} text="Locks its login. The login is never reused." />
              <Step icon={LinkIcon} text={`Removes its machine from ${company}`} />
              {deleteFiles ? (
                <Step
                  icon={TriangleAlertIcon}
                  text="Deletes its files and storage for good"
                  danger
                />
              ) : (
                <Step icon={FolderIcon} text="Keeps its files on the machine" />
              )}
            </ul>
            <p className="text-muted-foreground text-xs">Other seats aren't touched.</p>
            <label className="flex items-start gap-2">
              <Checkbox
                className="mt-0.5"
                checked={deleteFiles}
                onCheckedChange={(value) => onDeleteFilesChange(value === true)}
              />
              <span className="flex flex-col">
                Also delete its files
                <span className="text-muted-foreground text-xs">This can't be undone.</span>
              </span>
            </label>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={deleteFiles ? "destructive" : "default"} onClick={onContinue}>
            Continue
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const command = (personId: string, deleteFiles: boolean, apply: boolean) =>
  [
    "sudo /opt/banneret-pool/banneret pool seat-remove",
    personId,
    ...(deleteFiles ? ["--purge"] : []),
    ...(apply ? ["--apply"] : []),
  ].join(" ");

function CommandLine({ value, onCopy }: { value: string; onCopy: (value: string) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 py-1 ps-2.5 pe-1">
      <code className="select-all break-all font-mono text-xs">{value}</code>
      <Button size="xs" variant="ghost" onClick={() => onCopy(value)}>
        <CopyIcon />
        Copy
      </Button>
    </div>
  );
}

export function RemoveSeatCommandDialog({
  open,
  host,
  personId,
  deleteFiles,
  onCopy,
  onClose,
  onRan,
}: {
  readonly open: boolean;
  readonly host: string;
  readonly personId: string;
  readonly deleteFiles: boolean;
  readonly onCopy: (value: string) => void;
  readonly onClose: () => void;
  readonly onRan: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Run this on {host}</DialogTitle>
          <DialogDescription>Sign in as an administrator on that machine.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">1. Check first (changes nothing)</p>
            <CommandLine value={command(personId, deleteFiles, false)} onCopy={onCopy} />
            <p className="mt-1 font-medium">
              2. Remove the seat{deleteFiles ? " and delete its files" : ""}
            </p>
            <CommandLine value={command(personId, deleteFiles, true)} onCopy={onCopy} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={onRan}>I've run it</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The two ways a removal can end short: part way, or locked but still in the company. */
export function SeatRemovalProblemDialog({
  open,
  seat,
  problem,
  company,
  personId,
  deleteFiles = false,
  onCopy,
  onOpenMachines,
  onClose,
}: {
  readonly open: boolean;
  readonly seat: number;
  readonly problem: "stopped" | "stillInCompany";
  readonly company: string;
  readonly personId: string;
  readonly deleteFiles?: boolean;
  readonly onCopy: (value: string) => void;
  readonly onOpenMachines: () => void;
  readonly onClose: () => void;
}) {
  const stopped = problem === "stopped";
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {stopped
              ? `Seat ${seat} is still listed`
              : `Seat ${seat} is locked, but not fully removed`}
          </DialogTitle>
          <DialogDescription>
            {stopped
              ? "The removal may have stopped part way."
              : "What to do if the command reports it couldn't leave the company."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm">
            {stopped ? (
              <>
                <Alert variant="warning">
                  <TriangleAlertIcon />
                  <AlertTitle>Run the same command again</AlertTitle>
                  <AlertDescription>
                    It picks up where it stopped. Steps already done are skipped.
                  </AlertDescription>
                </Alert>
                <CommandLine value={command(personId, deleteFiles, true)} onCopy={onCopy} />
              </>
            ) : (
              <>
                <Alert variant="error">
                  <TriangleAlertIcon />
                  <AlertTitle>Its machine is still part of {company}</AlertTitle>
                  <AlertDescription>
                    The seat can't be used. Its files are not deleted until its machine is removed.
                  </AlertDescription>
                </Alert>
                <ol className="list-decimal ps-5">
                  <li>Remove its machine from the Machines list.</li>
                  <li>Run the command again.</li>
                </ol>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {stopped ? null : (
            <Button variant="outline" onClick={onOpenMachines}>
              Open Machines
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// Banneret Hub: encryption for the Git memory copy. The row offers it, a recovery phrase opens the
// copy on another machine, and each way copying can stop says so on the row. MemoryGitCopy wires it.
import { CopyIcon, LockIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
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
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";

export type GitCopyState =
  | "empty"
  | "plain"
  | "encrypted"
  | "locked"
  /** The repository lost its encryption. */
  | "missing"
  /** A note file was changed outside the app. */
  | "altered"
  /** A newer app version encrypted it. */
  | "newer";

/** The "Private Git repository" row under Copy destinations. The address field gets its own name. */
export function GitCopyRow({
  state,
  address,
  changed,
  onDiscard,
  upToDate,
  projectNotes,
  includeProjects,
  onAddressChange,
  onIncludeProjectsChange,
  onSave,
  onEncrypt,
  onSync,
  onChangePhrase,
  onUnlock,
  onRetry,
  onUpdate,
}: {
  readonly state: GitCopyState;
  readonly address: string;
  readonly changed: boolean;
  readonly onDiscard: () => void;
  /** The last sync of an encrypted copy worked. */
  readonly upToDate: boolean;
  /** A company workspace chooses whether project notes are copied. */
  readonly projectNotes: boolean;
  readonly includeProjects: boolean;
  readonly onAddressChange: (value: string) => void;
  readonly onIncludeProjectsChange: (value: boolean) => void;
  readonly onSave: () => void;
  readonly onEncrypt: () => void;
  readonly onSync: () => void;
  readonly onChangePhrase: () => void;
  readonly onUnlock: () => void;
  readonly onRetry: () => void;
  readonly onUpdate: () => void;
}) {
  const stopped = <span className="text-destructive-foreground">Stopped</span>;
  const button = (label: ReactNode, onClick: () => void, filled = false) => (
    <Button size="sm" variant={filled ? "default" : "outline"} onClick={onClick}>
      {label}
    </Button>
  );
  const row: Record<GitCopyState, { readonly text: ReactNode; readonly actions?: ReactNode }> = {
    empty: { text: "Notes are copied to a private repository you own." },
    plain: {
      text: (
        <>
          <span className="text-warning-foreground">Unencrypted</span> · Notes are copied as plain
          text.
        </>
      ),
      actions: button(
        <>
          <LockIcon />
          Encrypt…
        </>,
        onEncrypt,
      ),
    },
    encrypted: {
      text: (
        <>
          <span className="text-success-foreground">Encrypted</span> ·{" "}
          {upToDate ? "Up to date" : "Not up to date"}
        </>
      ),
      actions: (
        <>
          {button("Sync now", onSync)}
          {button("Change phrase…", onChangePhrase)}
        </>
      ),
    },
    locked: {
      text: (
        <>
          <span className="text-warning-foreground">Locked on this computer</span> · Nothing is
          copied until you enter the recovery phrase.
        </>
      ),
      actions: button("Unlock…", onUnlock, true),
    },
    missing: {
      text: (
        <>
          {stopped} · This repository is no longer encrypted. Nothing is copied until you set it up
          again.
        </>
      ),
      actions: button("Set up again…", onEncrypt, true),
    },
    altered: {
      text: (
        <>
          {stopped} · A note file was changed outside Banneret Hub. Nothing was copied or brought
          in.
        </>
      ),
      actions: button("Try again", onRetry),
    },
    newer: {
      text: (
        <>
          <span className="text-warning-foreground">Stopped</span> · A newer version of Banneret Hub
          encrypted this copy.
        </>
      ),
      actions: button("Update Banneret Hub", onUpdate),
    },
  };
  const draft = !address.trim()
    ? "Save to stop copying. The saved settings still apply until then."
    : state === "empty" || state === "plain"
      ? "Unsaved changes. Saving can copy notes as plain text."
      : "Unsaved changes. The saved settings still apply.";
  return (
    <div className="grid min-w-0 gap-2 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h4 className="font-medium text-sm">Private Git repository</h4>
          <p className="text-muted-foreground text-xs">{changed ? draft : row[state].text}</p>
        </div>
        {!changed && row[state].actions ? (
          <div className="flex flex-wrap gap-2">{row[state].actions}</div>
        ) : null}
      </div>
      <label className="grid gap-1.5 font-medium text-sm">
        Repository address
        <Input
          value={address}
          placeholder="https://… or git@…"
          onChange={(event) => onAddressChange(event.target.value)}
        />
      </label>
      {projectNotes ? (
        <label className="flex items-center gap-2 text-sm">
          <Switch size="sm" checked={includeProjects} onCheckedChange={onIncludeProjectsChange} />
          Include project notes
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onSave}>
          Save
        </Button>
        {changed ? (
          button("Discard changes", onDiscard)
        ) : state === "empty" ? null : (
          <span className="text-muted-foreground text-xs">
            Clear the address and save to stop copying.
          </span>
        )}
      </div>
    </div>
  );
}

/** Asked once, in the app, naming the address. */
export function ConfirmPrivateRepoDialog({
  open,
  repository,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly repository: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Is this repository private?</AlertDialogTitle>
          <AlertDialogDescription>
            Banneret Hub can't check who can read{" "}
            <strong className="font-medium text-foreground">{repository}</strong>. Continue only if
            it is private: your memory notes will be copied there.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={onConfirm}>Yes, it's private</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Shows a new recovery phrase once. The button waits for "I saved it". */
export function GitRecoveryPhraseDialog({
  open,
  change,
  phrase,
  saved,
  onSavedChange,
  onCopy,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  /** Replacing the phrase, not turning encryption on. */
  readonly change: boolean;
  readonly phrase: string;
  readonly saved: boolean;
  readonly onSavedChange: (saved: boolean) => void;
  readonly onCopy: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {change ? "Save your new recovery phrase" : "Save your recovery phrase"}
          </DialogTitle>
          <DialogDescription>
            You need it to open this copy on another machine. It is shown once.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 py-1.5 ps-2.5 pe-1.5">
              <p className="select-all break-all font-mono text-sm">{phrase}</p>
              <Button size="xs" variant="ghost" onClick={onCopy}>
                <CopyIcon />
                Copy
              </Button>
            </div>
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertTitle>
                {change
                  ? "The old phrase still opens older versions"
                  : "Older copies stay readable"}
              </AlertTitle>
              <AlertDescription>
                {change
                  ? "Other machines stop copying until they get the new phrase."
                  : "What was already copied as plain text stays in the repository's history. Update your other machines before you turn this on."}
              </AlertDescription>
            </Alert>
            <p className="text-muted-foreground text-xs">
              If you lose the phrase and every unlocked machine, you can't open the copy.
            </p>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={saved} onCheckedChange={(next) => onSavedChange(next === true)} />
              I saved the phrase somewhere private.
            </label>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={!saved} onClick={onConfirm}>
            {change ? "Change phrase" : "Encrypt copy"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function UnlockGitCopyDialog({
  open,
  phrase,
  wrong,
  onPhraseChange,
  onCancel,
  onUnlock,
}: {
  readonly open: boolean;
  readonly phrase: string;
  /** The last try did not open the copy. */
  readonly wrong: boolean;
  readonly onPhraseChange: (phrase: string) => void;
  readonly onCancel: () => void;
  readonly onUnlock: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Unlock the Git copy</DialogTitle>
          <DialogDescription>
            Enter the recovery phrase you saved when you set up encryption.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-2">
            <label className="grid gap-1.5 text-sm">
              Recovery phrase
              <Textarea
                autoComplete="off"
                spellCheck={false}
                rows={3}
                value={phrase}
                onChange={(event) => onPhraseChange(event.target.value)}
              />
            </label>
            {wrong ? (
              <p role="alert" className="text-destructive-foreground text-xs">
                That phrase doesn't open this copy. Nothing changed.
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onUnlock}>Unlock</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

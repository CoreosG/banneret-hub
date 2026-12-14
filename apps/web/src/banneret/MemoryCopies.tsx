import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  MemoryRelayCopyInput,
  MemoryRelayCopyView,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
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
import { Textarea } from "../components/ui/textarea";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { MemoryGitCopy } from "./MemoryGitCopy";

const relayCopy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-relay-copy",
  tag: "memory.relayCopy",
});

type Action = MemoryRelayCopyInput extends infer I
  ? I extends { threadId: unknown }
    ? Omit<I, "threadId">
    : never
  : never;
type Dialogs =
  | { kind: "setup"; phrase: string; pendingId: string; saved: boolean }
  | {
      kind: "restore";
      phrase: string;
      preview?: MemoryRelayCopyView["preview"];
      pendingId?: string;
    }
  | { kind: "remove" };

function Row({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-2 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h4 className="font-medium text-sm">{title}</h4>
          <p className="text-muted-foreground text-xs">{description}</p>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** The section's heading and its destinations box; the rows after the first two follow the box. */
function CopiesFrame({ children }: { children: ReactNode }) {
  const headingId = useId();
  const [relay, git, ...rest] = Children.toArray(children);
  return (
    <section className="grid min-w-0 gap-3" aria-labelledby={headingId}>
      <div>
        <h3 id={headingId} className="font-medium text-sm">
          Memory copies
        </h3>
        <p className="text-muted-foreground text-xs">
          Choose where to keep a copy of your private notes.
        </p>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <h4 className="font-medium text-xs">Copy destinations</h4>
        <div className="min-w-0 divide-y rounded-lg border">
          {relay}
          {git}
        </div>
      </div>
      {rest}
    </section>
  );
}

/** The section before an orchestrator is chosen: copies belong to an orchestrator's notes. */
export function MemoryCopiesUnchosen() {
  const choose = "Choose an orchestrator above to set up copies of its notes.";
  return (
    <CopiesFrame>
      <Row title="Company relay" description={choose} />
      <Row
        title="Private Git repository"
        description="Notes are copied to a private repository you own."
      />
    </CopiesFrame>
  );
}

/** Settings → Memory: where copies of this orchestrator's private notes go. */
export function MemoryCopies({ environmentId, threadId }: ScopedThreadRef) {
  const loaded = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, relayCopy, {
      environmentId,
      input: { threadId, action: "read" },
    });
    if (result._tag !== "Success") throw new Error("Could not read memory copy settings.");
    return result.value;
  }, threadId);
  const [latest, setLatest] = useState<MemoryRelayCopyView>();
  const [dialog, setDialog] = useState<Dialogs>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const view = latest ?? loaded.value;
  const unlocking = useRef<Action | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release a late relay preview if settings unmount while unlocking
  useEffect(
    () => () => {
      unlocking.current = null;
    },
    [],
  );

  async function call(action: Action) {
    if (action.action === "unlock") unlocking.current = action;
    setBusy(true);
    setError(undefined);
    const result = await runAtomCommand(appAtomRegistry, relayCopy, {
      environmentId,
      input: { threadId, ...action } as MemoryRelayCopyInput,
    });
    if (action.action === "unlock") {
      // Cancel can win while the relay is still preparing a preview. Release its one-use
      // step without reopening the dialog or showing an error from the abandoned request.
      if (unlocking.current !== action) {
        if (result._tag === "Success" && result.value.pendingId)
          await runAtomCommand(appAtomRegistry, relayCopy, {
            environmentId,
            input: { threadId, action: "cancel", pendingId: result.value.pendingId },
          });
        setBusy(false);
        return undefined;
      }
      unlocking.current = null;
    }
    setBusy(false);
    if (result._tag !== "Success") {
      setError("The relay copy could not be reached. Try again.");
      return undefined;
    }
    setLatest({ state: result.value.state, status: result.value.status });
    if (result.value.error) setError(result.value.error);
    return result.value;
  }
  const close = () => {
    unlocking.current = null;
    if (dialog?.kind === "setup") void call({ action: "cancel", pendingId: dialog.pendingId });
    if (dialog?.kind === "restore" && dialog.pendingId)
      void call({ action: "cancel", pendingId: dialog.pendingId });
    setDialog(undefined);
    setError(undefined);
  };

  const state = view?.state;
  const relay =
    state === "unavailable" ? (
      "Not offered here. A company relay that offers encrypted copies shows it here."
    ) : state === "active" ? (
      <>
        <span className="text-success-foreground">Encrypted</span> ·{" "}
        {view?.status || "Waiting to sync"}
      </>
    ) : state === "paused" ? (
      view?.status || "Paused. The encrypted copy stays on the relay until you remove it."
    ) : (
      "Encrypted with a recovery phrase when enabled."
    );
  const disabled = busy || !view;

  return (
    <CopiesFrame>
      <Row
        title="Company relay"
        description={state ? relay : "Checking whether the relay offers encrypted copies."}
        actions={
          state === "unavailable" || !state ? undefined : state === "active" ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void call({ action: "sync" })}
              >
                Sync now
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void call({ action: "pause" })}
              >
                Turn off
              </Button>
            </>
          ) : state === "paused" ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void call({ action: "resume" })}
              >
                Turn on
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => setDialog({ kind: "remove" })}
              >
                Remove relay copy…
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={async () => {
                const next = await call({ action: "setup" });
                if (next?.phrase && next.pendingId)
                  setDialog({
                    kind: "setup",
                    phrase: Redacted.value(next.phrase),
                    pendingId: next.pendingId,
                    saved: false,
                  });
              }}
            >
              Set up relay copy
            </Button>
          )
        }
      />
      <MemoryGitCopy environmentId={environmentId} threadId={threadId} />
      {state === "off" && (
        <div className="grid min-w-0 gap-1.5">
          <h4 className="font-medium text-xs">Recovery</h4>
          <div className="min-w-0 rounded-lg border">
            <Row
              title="Restore an encrypted copy"
              description="Use a recovery phrase from a previous setup."
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setDialog({ kind: "restore", phrase: "" })}
                >
                  Restore copy
                </Button>
              }
            />
          </div>
        </div>
      )}
      {!dialog && (error || loaded.error) && (
        <p role="alert" className="text-destructive-foreground text-xs">
          {error || loaded.error}
        </p>
      )}

      <Dialog open={dialog !== undefined} onOpenChange={(open) => !open && close()}>
        <DialogPopup className="max-w-lg">
          {dialog?.kind === "setup" && (
            <>
              <DialogHeader>
                <DialogTitle>Save your recovery phrase</DialogTitle>
                <DialogDescription>
                  Use this phrase to restore encrypted memory copies on another machine. Hub does
                  not keep it and cannot show it again.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="grid gap-3">
                  <p
                    data-testid="recovery-phrase"
                    className="select-all break-all rounded-md border bg-muted/50 p-2.5 font-mono text-sm"
                  >
                    {dialog.phrase}
                  </p>
                  <p className="text-warning-foreground text-xs">
                    If you lose the phrase and every unlocked machine, you cannot restore the
                    copies.
                  </p>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={dialog.saved}
                      onCheckedChange={(saved) => setDialog({ ...dialog, saved: saved === true })}
                    />
                    I saved the phrase somewhere private.
                  </label>
                  {error && (
                    <p role="alert" className="text-destructive-foreground text-xs">
                      {error}
                    </p>
                  )}
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button
                  disabled={!dialog.saved || busy}
                  onClick={async () => {
                    await call({
                      action: "confirm",
                      pendingId: dialog.pendingId,
                      acknowledged: true,
                    });
                    // Confirm consumes the setup step even on refusal. Show the error on the row.
                    setDialog(undefined);
                  }}
                >
                  Enable encrypted copy
                </Button>
              </DialogFooter>
            </>
          )}
          {dialog?.kind === "restore" && (
            <>
              <DialogHeader>
                <DialogTitle>Restore a memory copy</DialogTitle>
                <DialogDescription>
                  Unlock the company relay copy, then review what it adds. Notes on this machine are
                  never replaced: differing notes go to memory review.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="grid gap-3">
                  {dialog.preview ? (
                    <ul className="grid gap-1 text-sm" data-testid="restore-preview">
                      <li>{count(dialog.preview.restore, "note")} to restore</li>
                      <li>{count(dialog.preview.same, "note")} already on this machine</li>
                      <li>
                        {count(dialog.preview.review, "note")} that differ go to memory review
                      </li>
                      {dialog.preview.upload > 0 && (
                        <li>
                          {count(dialog.preview.upload, "note")} only on this machine will be copied
                        </li>
                      )}
                      {dialog.preview.unreadable > 0 && (
                        <li className="text-warning-foreground">
                          {count(dialog.preview.unreadable, "note")} could not be opened and stay on
                          the relay
                        </li>
                      )}
                    </ul>
                  ) : (
                    <label className="grid gap-1.5 text-sm">
                      Recovery phrase
                      <Textarea
                        autoComplete="off"
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                        disabled={busy}
                        rows={3}
                        value={dialog.phrase}
                        onChange={(event) => setDialog({ ...dialog, phrase: event.target.value })}
                      />
                    </label>
                  )}
                  {error && (
                    <p role="alert" className="text-destructive-foreground text-xs">
                      {error}
                    </p>
                  )}
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button variant="outline" onClick={close}>
                  Cancel
                </Button>
                {dialog.preview && dialog.pendingId ? (
                  <Button
                    disabled={busy}
                    onClick={async () => {
                      const next = await call({ action: "restore", pendingId: dialog.pendingId! });
                      // A submitted preview cannot be reused, even if the restore failed.
                      setDialog((current) =>
                        current === dialog && next?.state === "off" && next.error
                          ? { kind: "restore", phrase: "" }
                          : undefined,
                      );
                    }}
                  >
                    Restore notes
                  </Button>
                ) : (
                  <Button
                    disabled={busy || !dialog.phrase.trim()}
                    onClick={async () => {
                      const next = await call({
                        action: "unlock",
                        // Hub phrases have no outer whitespace; a paste often adds some.
                        phrase: Redacted.make(dialog.phrase.trim()),
                      });
                      if (next?.preview && next.pendingId)
                        setDialog({
                          kind: "restore",
                          phrase: "",
                          preview: next.preview,
                          pendingId: next.pendingId,
                        });
                    }}
                  >
                    Unlock copy
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
          {dialog?.kind === "remove" && (
            <>
              <DialogHeader>
                <DialogTitle>Remove the relay copy?</DialogTitle>
                <DialogDescription>
                  The relay deletes your encrypted notes and this machine forgets the copy key.
                  Notes on this machine stay. Relay backups may keep encrypted copies until they
                  expire; they stay unreadable without your recovery phrase.
                </DialogDescription>
              </DialogHeader>
              {error && (
                <DialogPanel>
                  <p role="alert" className="text-destructive-foreground text-xs">
                    {error}
                  </p>
                </DialogPanel>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy}
                  onClick={async () => {
                    const next = await call({ action: "remove" });
                    if (next && !next.error && next.state === "off") setDialog(undefined);
                  }}
                >
                  Remove relay copy
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogPopup>
      </Dialog>
    </CopiesFrame>
  );
}

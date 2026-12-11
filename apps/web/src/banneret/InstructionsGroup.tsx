// Banneret Hub: Settings → Memory → Instructions, one group for each connected computer. It reads
// the computer's files when the page opens and writes only what the person asks for.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  InstructionsError,
  type InstructionsInput,
  type InstructionsPreviewView,
  type InstructionsView,
  instructionsMethod,
  setupSyncMethod,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  driftNotice,
  previewModel,
  problemText,
  savedLabel,
  sectionStatus,
} from "./instructions.logic";
import {
  InstructionBackups,
  InstructionsEditedCard,
  InstructionsFailedAlert,
  InstructionsPreviewDialog,
  InstructionsSection,
  UndoInstructionsDialog,
} from "./InstructionsSettings";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:instructions",
  tag: instructionsMethod,
});
const setupSync = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:instructions-reference-only",
  tag: setupSyncMethod,
});

const isInstructionsError = Schema.is(InstructionsError);

async function call(environmentId: EnvironmentId, input: InstructionsInput) {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") return { ok: true as const, view: result.value };
  const error = Cause.squash(result.cause);
  return { ok: false as const, error: isInstructionsError(error) ? error : null };
}

type Problem = Pick<InstructionsError, "reason" | "file">;

function MachineInstructions({
  environmentId,
  machine,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | undefined;
}) {
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const [view, setView] = useState<InstructionsView | null>(null);
  const [preview, setPreview] = useState<InstructionsPreviewView | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const [backup, setBackup] = useState<{ file: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load this computer's files when its group mounts
  useEffect(() => {
    if (!permitted) return;
    let current = true;
    void call(environmentId, { kind: "status" }).then((answer) => {
      if (!current) return;
      if (answer.ok) setView(answer.view);
      // A refused read means this caller is not the person, so there is nothing to show it.
      else if (answer.error && answer.error.reason !== "refused") setProblem(answer.error);
    });
    return () => {
      current = false;
    };
  }, [environmentId, permitted]);

  async function reload() {
    const answer = await call(environmentId, { kind: "status" });
    if (answer.ok) setView(answer.view);
  }

  /** Runs one action; the computer's answer replaces what is shown. */
  async function act(input: InstructionsInput) {
    if (busy) return null;
    setBusy(true);
    setProblem(null);
    const answer = await call(environmentId, input);
    if (answer.ok) setView(answer.view);
    else {
      setProblem(answer.error ?? { reason: "failed" });
      // The files may have moved under what is shown.
      await reload();
    }
    setBusy(false);
    return answer;
  }

  async function openPreview() {
    const answer = await act({ kind: "preview" });
    if (answer?.ok && answer.view.preview) setPreview(answer.view.preview);
  }

  async function apply(previewId: string) {
    await act({ kind: "apply", previewId });
    setPreview(null);
  }

  async function openBackup(path: string, file: string) {
    const answer = await act({ kind: "backup", path });
    if (answer?.ok) setBackup({ file, text: answer.view.original ?? "" });
  }

  async function markReferenceOnly(referenceOnly: boolean) {
    setBusy(true);
    setProblem(null);
    const result = await runAtomCommand(appAtomRegistry, setupSync, {
      environmentId,
      input: { projectId: null, action: { kind: "referenceOnly", referenceOnly } },
    });
    if (result._tag !== "Success") setProblem({ reason: "failed" });
    await reload();
    setBusy(false);
  }

  if (!permitted || (view && !view.supported)) return null;

  const alert = !problem ? null : problem.reason === "failed" && problem.file ? (
    <InstructionsFailedAlert file={problem.file} onPreviewAgain={() => void openPreview()} />
  ) : (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>Instructions</AlertTitle>
      <AlertDescription>{problemText(problem.reason)}</AlertDescription>
      {problem.reason === "stale" ? (
        <AlertAction>
          <Button size="xs" variant="outline" onClick={() => void openPreview()}>
            Preview again
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
  if (!view) return alert;

  const applied = view.state === "applied";
  return (
    <>
      {alert}
      {view.drift.map((drift) => {
        if (drift.state === "edited") {
          const resolve = (choice: "move" | "keep" | "discard") =>
            void act({ kind: "resolve", path: drift.path, choice });
          return (
            <InstructionsEditedCard
              key={drift.path}
              file={drift.label}
              agent={drift.agent ?? ""}
              added={drift.added}
              copy={drift.copy ?? false}
              disabled={busy || view.referenceOnly}
              onMove={() => resolve("move")}
              onKeep={() => resolve("keep")}
              onDiscard={() => resolve("discard")}
            />
          );
        }
        const notice = driftNotice(drift.state, drift.label, drift.agent ?? "");
        return (
          <Alert key={`${drift.state}:${drift.path}`} variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>{notice.description}</AlertDescription>
            {notice.action ? (
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || view.referenceOnly}
                  onClick={() => void openPreview()}
                >
                  {notice.action}
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        );
      })}
      {view.left.length ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>Left as they are: {view.left.join(", ")}</AlertTitle>
          <AlertDescription>
            They changed after you applied, so Undo did not touch them. The originals are under
            Backups.
          </AlertDescription>
        </Alert>
      ) : null}
      <InstructionsSection
        status={sectionStatus(view)}
        agents={view.agents}
        referenceOnly={view.referenceOnly}
        canUndo={view.canUndo}
        disabled={busy}
        {...(machine && { machine })}
        onPreview={() => void openPreview()}
        onUndo={() => setConfirmingUndo(true)}
        onReferenceOnlyChange={(value) => void markReferenceOnly(value)}
      />
      {(applied || view.left.length > 0) && view.backups.length > 0 ? (
        <InstructionBackups
          backups={view.backups.map((saved) => ({
            id: saved.path,
            file: saved.label,
            saved: savedLabel(saved.savedAt, new Date()),
          }))}
          onView={(path) =>
            void openBackup(path, view.backups.find((saved) => saved.path === path)?.label ?? path)
          }
        />
      ) : null}
      {preview ? (
        <InstructionsPreviewDialog
          open
          preview={previewModel(preview)}
          applying={busy}
          onCancel={() => setPreview(null)}
          onApply={() => void apply(preview.id)}
        />
      ) : null}
      <UndoInstructionsDialog
        open={confirmingUndo}
        files={view.backups.map((saved) => saved.label)}
        onOpenChange={setConfirmingUndo}
        onConfirm={() => {
          setConfirmingUndo(false);
          void act({ kind: "undo" });
        }}
      />
      <Dialog open={backup !== null} onOpenChange={(open) => (open ? undefined : setBackup(null))}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{backup?.file} before you applied</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border p-3 font-mono text-xs">
              {backup?.text}
            </pre>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function InstructionsGroup() {
  const { connectedEnvironments } = useSettingsScope();
  return connectedEnvironments.map(({ environmentId, label }) => (
    <MachineInstructions
      key={environmentId}
      environmentId={environmentId}
      machine={connectedEnvironments.length > 1 ? label : undefined}
    />
  ));
}

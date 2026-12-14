// Banneret Hub: Settings → Memory → Instructions, one group for each connected computer, then one
// for a project's own files. It reads the files when the page opens and again when a turn ends, and
// writes only what the person asks for. A project merge that would change a file git tracks is copied
// or handed to an agent in a new thread instead.
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  InstructionsError,
  type InstructionsInput,
  type InstructionsPreviewView,
  type InstructionsView,
  instructionsMethod,
  type ProjectId,
  setupSyncMethod,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, use, useEffect, useState } from "react";

import { CurrentChatFollows } from "./ChatFollows";
import { ModalThread } from "./modalThread";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { connectionAtomRuntime } from "../connection/runtime";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProjects, useThreadShells } from "../state/entities";
import {
  applyPrompt,
  driftNotice,
  mergedText,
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
  ProjectInstructionsSection,
  ProjectPicker,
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

/** Changes each time a turn ends on that computer: an agent may have written its file. */
function useLastTurnEnd(environmentId: EnvironmentId) {
  return useThreadShells().reduce((latest, thread) => {
    const ended = thread.environmentId === environmentId ? thread.latestRun?.completedAt : null;
    return ended && ended > latest ? ended : latest;
  }, "");
}

/** One computer's own files, or with `project` the files of one of its projects. */
function InstructionsFiles({
  environmentId,
  machine,
  project,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | undefined;
  readonly project?: {
    readonly id: ProjectId;
    readonly title: string;
    readonly picker: ReactNode;
  };
}) {
  const projectId = project?.id;
  const target = projectId ? { projectId } : {};
  const lastTurnEnd = useLastTurnEnd(environmentId);
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const [view, setView] = useState<InstructionsView | null>(null);
  const [preview, setPreview] = useState<InstructionsPreviewView | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const [backup, setBackup] = useState<{ file: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const openThread = useNewThreadHandler();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load this computer's files when its group mounts
  useEffect(() => {
    if (!permitted) return;
    let current = true;
    void call(environmentId, { kind: "status", ...(projectId && { projectId }) }).then((answer) => {
      if (!current) return;
      if (answer.ok) setView(answer.view);
      // A refused read means this caller is not the person, so there is nothing to show it.
      else if (answer.error && answer.error.reason !== "refused") setProblem(answer.error);
    });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- an ended turn is why to read again
  }, [environmentId, permitted, projectId, lastTurnEnd]);

  async function reload() {
    const answer = await call(environmentId, { kind: "status", ...target });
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
    const answer = await act({ kind: "preview", ...target });
    if (answer?.ok && answer.view.preview) setPreview(answer.view.preview);
  }

  async function apply(previewId: string) {
    await act({ kind: "apply", previewId, ...target });
    setPreview(null);
  }

  /** A new thread in the project's own folder, with the merge as its prompt, for the person to send. */
  async function askAgent(id: ProjectId, files: InstructionsPreviewView["files"]) {
    setPreview(null);
    await openThread(scopeProjectRef(environmentId, id), {
      prompt: applyPrompt(files),
      envMode: "local",
    });
  }

  async function openBackup(path: string, file: string) {
    const answer = await act({ kind: "backup", path, ...target });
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
  const inProject = project !== undefined;
  const shown = (file: string) => (project ? `${project.title}/${file}` : file);

  const alert = !problem ? null : problem.reason === "failed" && problem.file ? (
    <InstructionsFailedAlert file={problem.file} onPreviewAgain={() => void openPreview()} />
  ) : (
    <Alert variant="error">
      <TriangleAlertIcon />
      <AlertTitle>Instructions</AlertTitle>
      <AlertDescription>{problemText(problem.reason, inProject)}</AlertDescription>
      {problem.reason === "stale" ? (
        <AlertAction>
          <Button size="xs" variant="outline" onClick={() => void openPreview()}>
            Preview again
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
  // The picker stays, so a project that cannot be read can be left.
  if (!view)
    return (
      <>
        {alert}
        {project ? <ProjectPicker machine={machine} picker={project.picker} /> : null}
      </>
    );

  const applied = view.state === "applied";
  return (
    <>
      {alert}
      {view.drift.map((drift) => {
        if (drift.state === "edited") {
          const resolve = (choice: "move" | "keep" | "discard") =>
            void act({ kind: "resolve", path: drift.path, choice, ...target });
          return (
            <InstructionsEditedCard
              key={drift.path}
              file={shown(drift.label)}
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
        const notice = driftNotice(drift.state, shown(drift.label), drift.agent ?? "");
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
      {project ? (
        <ProjectInstructionsSection
          status={sectionStatus(view)}
          agents={view.agents}
          referenceOnly={view.referenceOnly}
          canUndo={view.canUndo}
          disabled={busy}
          {...(machine && { machine })}
          picker={project.picker}
          onPreview={() => void openPreview()}
          onUndo={() => setConfirmingUndo(true)}
        />
      ) : (
        <InstructionsSection
          status={sectionStatus(view)}
          agents={view.agents}
          referenceOnly={view.referenceOnly}
          canUndo={view.canUndo}
          disabled={busy}
          {...(machine && { machine })}
          keepInStep={view.keepInStep}
          onPreview={() => void openPreview()}
          onUndo={() => setConfirmingUndo(true)}
          onKeepInStepChange={(on) => void act({ kind: "keepInStep", on })}
          onReferenceOnlyChange={(value) => void markReferenceOnly(value)}
        />
      )}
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
          preview={previewModel(preview, inProject)}
          applying={busy}
          handOver={
            projectId && preview.tracked.length
              ? {
                  copied: isCopied,
                  onCopy: () => copyToClipboard(mergedText(preview.files), undefined),
                  onAsk: () => void askAgent(projectId, preview.files),
                }
              : undefined
          }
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
          void act({ kind: "undo", ...target });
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

/** The project card of one computer. Nothing is read until a project is chosen. */
function ProjectInstructions({
  environmentId,
  machine,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | undefined;
}) {
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [chosen, setChosen] = useState<ProjectId | null>(null);
  const project = projects.find((candidate) => candidate.id === chosen);
  if (!permitted || projects.length === 0) return null;
  const picker = (
    <Select
      value={project?.id ?? ""}
      onValueChange={(value) => setChosen((value || null) as ProjectId | null)}
    >
      <SelectTrigger size="sm" className="w-48" aria-label="Project">
        <SelectValue>{project?.title ?? "Choose a project"}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {projects.map((candidate) => (
          <SelectItem key={candidate.id} value={candidate.id}>
            {candidate.title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
  if (!project) return <ProjectPicker machine={machine} picker={picker} />;
  return (
    <InstructionsFiles
      key={project.id}
      environmentId={environmentId}
      machine={machine}
      project={{ id: project.id, title: project.title, picker }}
    />
  );
}

export function InstructionsGroup() {
  const chat = use(ModalThread);
  const { connectedEnvironments } = useSettingsScope();
  const machines = connectedEnvironments.map(({ environmentId, label }) => ({
    environmentId,
    machine: connectedEnvironments.length > 1 ? label : undefined,
  }));
  return (
    <>
      {chat && machines.some(({ environmentId }) => environmentId === chat.environmentId) ? (
        <CurrentChatFollows {...chat} />
      ) : null}
      {machines.map((props) => (
        <InstructionsFiles key={props.environmentId} {...props} />
      ))}
      {machines.map((props) => (
        <ProjectInstructions key={props.environmentId} {...props} />
      ))}
    </>
  );
}

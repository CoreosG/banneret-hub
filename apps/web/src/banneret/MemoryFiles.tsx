// Banneret Hub: the Memory page with the agents' own files: matching, import by link, and the
// notes that came from a file. The app only reads those files.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  MEMORY_FILE_CHANGED,
  MEMORY_SECRET_REFUSED,
  type MemoryProviderFilesRequest,
  type MemoryProviderFilesView,
  type MemoryReviewNote,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { FileTextIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { importableFiles, noteFiles, noteLayer, otherProjects } from "./memoryFilesView";
import { MemoryPage } from "./memoryPage/MemoryPage";
import {
  ImportMemoryFileDialog,
  ImportMemoryPreviewDialog,
  importedNotesToast,
  NoteAlsoIn,
  NoteSourceChanged,
  NoteSourceLink,
  SkipKnownNotesSetting,
} from "./MemorySources";
import type { MemoryView } from "./memoryView";

const providerFiles = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-provider-files",
  tag: "memory.providerFiles",
});

type Request = MemoryProviderFilesRequest extends infer R
  ? R extends { threadId: unknown }
    ? Omit<R, "threadId">
    : never
  : never;

type Preview = NonNullable<MemoryProviderFilesView["preview"]>;
type Importing =
  | { readonly step: "choose"; readonly selected: string }
  | {
      readonly step: "preview";
      readonly source: string;
      readonly state: "ready" | "stale" | "secret";
      readonly preview: Preview | undefined;
      readonly picked: ReadonlySet<number>;
    };

const refusal = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "detail" in error &&
  typeof error.detail === "string"
    ? error.detail
    : "Could not reach this machine's memory. Try again.";

export function MemoryPageWithFiles({
  threadRef: { environmentId, threadId },
  view,
  back,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly view: MemoryView;
  readonly back: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [importing, setImporting] = useState<Importing>();
  // Another project the person chose to import from, with the files found there.
  const [from, setFrom] = useState<{
    readonly projectId: ProjectId;
    readonly sources: MemoryProviderFilesView["sources"];
  }>();
  const project = from ? { projectId: from.projectId } : {};
  const [busy, setBusy] = useState(false);

  async function call(request: Request) {
    const result = await runAtomCommand(appAtomRegistry, providerFiles, {
      environmentId,
      input: { threadId, ...request } as MemoryProviderFilesRequest,
    });
    if (result._tag !== "Success") throw new Error(refusal(Cause.squash(result.cause)));
    return result.value;
  }
  // A machine that cannot answer shows the page without its file controls.
  const files = useChatRead(
    () => call({ kind: "read" }),
    [environmentId, threadId, view.revision, revision].join(":"),
  ).value;

  /** One change to a note or the switch, then both reads again. */
  async function change(request: Request) {
    setBusy(true);
    try {
      await call(request);
    } catch (error) {
      toastManager.add({ type: "error", title: (error as Error).message });
    }
    setBusy(false);
    setRevision((previous) => previous + 1);
    view.refresh();
  }

  // Reads can outlive Cancel and even the next visit to the picker.
  const pendingRead = useRef<symbol | null>(null);
  function cancelImport() {
    pendingRead.current = null;
    setImporting(undefined);
    setLoading(false);
  }
  const [loading, setLoading] = useState(false);

  async function preview(source: string) {
    const opened = { step: "preview", source, picked: new Set<number>() } as const;
    const read = Symbol();
    pendingRead.current = read;
    setLoading(true);
    try {
      const { preview } = await call({ kind: "preview", source, ...project });
      if (pendingRead.current !== read) return;
      setImporting({ ...opened, state: "ready", preview: preview ?? undefined });
    } catch (error) {
      if (pendingRead.current !== read) return;
      if ((error as Error).message === MEMORY_SECRET_REFUSED)
        setImporting({ ...opened, state: "secret", preview: undefined });
      else toastManager.add({ type: "error", title: (error as Error).message });
    }
    setLoading(false);
  }

  async function importPicked(current: Extract<Importing, { step: "preview" }>) {
    if (!current.preview) return;
    setBusy(true);
    try {
      const { imported } = await call({
        kind: "import",
        ...project,
        source: current.source,
        digest: current.preview.digest,
        lines: [...current.picked],
      });
      setImporting(undefined);
      if (!imported) {
        toastManager.add({
          type: "error",
          title: "Could not confirm the import",
          description: "Check the review queue before trying again.",
        });
      } else if (!imported.proposed) {
        toastManager.add({
          type: "info",
          title: "No new notes to review",
          description: "The selected lines were already imported.",
        });
      } else {
        const id = toastManager.add(
          importedNotesToast(
            imported.proposed,
            () => {
              toastManager.close(id);
              back();
            },
            imported.skipped,
          ),
        );
      }
      view.refresh();
      setRevision((previous) => previous + 1);
    } catch (error) {
      const message = (error as Error).message;
      if (message === MEMORY_FILE_CHANGED) setImporting({ ...current, state: "stale" });
      else if (message === MEMORY_SECRET_REFUSED)
        setImporting({ ...current, state: "secret", preview: undefined });
      else toastManager.add({ type: "error", title: message });
    }
    setBusy(false);
  }

  async function chooseProject(projectId: ProjectId) {
    const read = Symbol();
    pendingRead.current = read;
    setLoading(true);
    try {
      const { sources } = await call({ kind: "read", projectId });
      if (pendingRead.current !== read) return;
      setFrom({ projectId, sources });
      setImporting({ step: "choose", selected: sources[0]?.id ?? "" });
    } catch (error) {
      if (pendingRead.current !== read) return;
      toastManager.add({ type: "error", title: (error as Error).message });
    }
    setLoading(false);
  }

  const sources = from?.sources ?? files?.sources ?? [];
  const projects = files ? otherProjects(files) : [];
  const chosen = projects.find((entry) => (from ? entry.id === from.projectId : entry.current));
  const open = importing?.step === "preview" ? importing : undefined;
  const fileName = sources.find((source) => source.id === open?.source)?.file ?? "this file";
  const choose = () => setImporting({ step: "choose", selected: sources[0]?.id ?? "" });
  const start = () => {
    setFrom(undefined);
    setImporting({ step: "choose", selected: files?.sources[0]?.id ?? "" });
  };

  const underNote = (note: MemoryReviewNote) => {
    if (!files) return null;
    const { alsoIn, link } = noteFiles(files, note);
    const target = { layer: noteLayer(note), key: note.key };
    return (
      <>
        {alsoIn.map((entry) => (
          <NoteAlsoIn
            key={entry.agent}
            {...entry}
            onSendAnyway={() =>
              void change({ kind: "sendAnyway", ...target, provider: entry.agent, on: true })
            }
            onStopSending={() =>
              void change({ kind: "sendAnyway", ...target, provider: entry.agent, on: false })
            }
          />
        ))}
        {!link ? null : link.state === "changed" && link.change ? (
          <NoteSourceChanged
            file={link.file}
            before={note.text}
            after={link.change.text}
            onUseNew={() =>
              void change({
                kind: "update",
                ...target,
                version: link.version,
                digest: link.change!.digest,
                line: link.change!.line,
              })
            }
            onKeep={() => void change({ kind: "unlink", ...target })}
          />
        ) : (
          // Changed with no wording to offer reads the same to the person: the line is gone.
          <NoteSourceLink
            file={link.file}
            line={link.line}
            missing={link.state !== "current"}
            onUnlink={() => void change({ kind: "unlink", ...target })}
          />
        )}
      </>
    );
  };

  return (
    <>
      {files && view.writable && view.notes.length > 0 ? (
        <div className="px-3 pt-3">
          <SkipKnownNotesSetting
            checked={files.matching}
            onCheckedChange={(enabled) => void change({ kind: "setMatching", enabled })}
          />
        </div>
      ) : null}
      <MemoryPage
        view={view}
        back={back}
        noteExtra={underNote}
        actions={
          view.writable && (files?.sources.length || projects.length) ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={start}>
              <FileTextIcon aria-hidden className="size-3" />
              Import from a file…
            </Button>
          ) : null
        }
      />
      <ImportMemoryFileDialog
        loading={loading}
        open={importing?.step === "choose"}
        picker={
          projects.length ? (
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium">Project</span>
              <Select
                value={chosen?.id ?? ""}
                disabled={busy || loading}
                onValueChange={(value) => {
                  if (value) void chooseProject(value as ProjectId);
                }}
              >
                <SelectTrigger size="sm" className="w-48" aria-label="Project">
                  <SelectValue>{chosen?.title ?? "Choose a project"}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {projects.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null
        }
        files={importableFiles(sources)}
        selected={importing?.step === "choose" ? importing.selected : ""}
        onSelect={(selected) => setImporting({ step: "choose", selected })}
        onCancel={cancelImport}
        onPreview={() => {
          if (importing?.step === "choose" && !busy) void preview(importing.selected);
        }}
      />
      <ImportMemoryPreviewDialog
        loading={loading}
        saving={busy}
        open={open !== undefined}
        file={fileName}
        state={open?.state ?? "ready"}
        lines={(open?.preview?.entries ?? []).map((entry) => ({
          line: entry.line,
          text: entry.text,
          picked: open!.picked.has(entry.line),
          alreadyImported: entry.linked,
        }))}
        leftOut={open?.preview?.skipped ?? 0}
        onToggle={(line) => {
          if (!open) return;
          const picked = new Set(open.picked);
          if (!picked.delete(line)) picked.add(line);
          setImporting({ ...open, picked });
        }}
        onCancel={cancelImport}
        onImport={() => {
          if (open && !busy) void importPicked(open);
        }}
        onReload={() => {
          if (open && !loading) void preview(open.source);
        }}
        onChooseAnother={choose}
      />
    </>
  );
}

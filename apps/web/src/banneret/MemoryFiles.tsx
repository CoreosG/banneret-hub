// Banneret Hub: the Memory page with the agents' own files: matching, import by link, and the
// notes that came from a file. The app only reads those files.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  MEMORY_FILE_CHANGED,
  MEMORY_SECRET_REFUSED,
  type MemoryProviderFilesRequest,
  type MemoryProviderFilesView,
  type MemoryReviewNote,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { FileTextIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { importableFiles, noteFiles, noteLayer } from "./memoryFilesView";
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

  async function preview(source: string) {
    const opened = { step: "preview", source, picked: new Set<number>() } as const;
    setBusy(true);
    try {
      const { preview } = await call({ kind: "preview", source });
      setImporting({ ...opened, state: "ready", preview: preview ?? undefined });
    } catch (error) {
      if ((error as Error).message === MEMORY_SECRET_REFUSED)
        setImporting({ ...opened, state: "secret", preview: undefined });
      else toastManager.add({ type: "error", title: (error as Error).message });
    }
    setBusy(false);
  }

  async function importPicked(current: Extract<Importing, { step: "preview" }>) {
    if (!current.preview) return;
    setBusy(true);
    try {
      const { imported } = await call({
        kind: "import",
        source: current.source,
        digest: current.preview.digest,
        lines: [...current.picked],
      });
      setImporting(undefined);
      const id = toastManager.add(
        importedNotesToast(imported?.proposed ?? 0, () => {
          toastManager.close(id);
          back();
        }),
      );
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

  const sources = files?.sources ?? [];
  const open = importing?.step === "preview" ? importing : undefined;
  const fileName = sources.find((source) => source.id === open?.source)?.file ?? "this file";
  const choose = () => setImporting({ step: "choose", selected: sources[0]?.id ?? "" });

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
          view.writable && sources.length > 0 ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={choose}>
              <FileTextIcon aria-hidden className="size-3" />
              Import from a file…
            </Button>
          ) : null
        }
      />
      <ImportMemoryFileDialog
        open={importing?.step === "choose"}
        files={importableFiles(sources)}
        selected={importing?.step === "choose" ? importing.selected : ""}
        onSelect={(selected) => setImporting({ step: "choose", selected })}
        onCancel={() => setImporting(undefined)}
        onPreview={() => {
          if (importing?.step === "choose" && !busy) void preview(importing.selected);
        }}
      />
      <ImportMemoryPreviewDialog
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
        onCancel={() => setImporting(undefined)}
        onImport={() => {
          if (open && !busy) void importPicked(open);
        }}
        onReload={() => {
          if (open) void preview(open.source);
        }}
        onChooseAnother={choose}
      />
    </>
  );
}

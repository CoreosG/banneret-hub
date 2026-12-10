import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_WORKSPACE_LABEL,
  type EnvironmentId,
  type MemoryMode,
  type MemoryProviderImport,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useMemoryModeRevision } from "./memoryModeRevision";
import { SettingsRow } from "../components/settings/settingsLayout";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:read-memory-mode",
  tag: "memory.getMode",
});
const write = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:write-memory-mode",
  tag: "memory.setMode",
});
const providerImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:import-provider-memory",
  tag: "memory.importProvider",
});
const pickerClass =
  "h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground disabled:opacity-50";
const layeredNotice = "Banneret notes stay, and provider memory resumes from the next session.";

const layeredItem = { value: "layered", label: "Layered" } as const;
const banneretOnlyItem = { value: "banneret_only", label: "Banneret-only" } as const;
const memoryOffNotice = "Turn on Banneret memory to choose Banneret-only.";

type Source = MemoryProviderImport["provider"];
type ImportFile = MemoryProviderImport["files"][number];

function ImportOffer({
  environmentId,
  workspaceId,
  close,
  enable,
}: {
  environmentId: EnvironmentId;
  workspaceId: string | null;
  close: () => void;
  enable: () => Promise<boolean>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [discarded, setDiscarded] = useState(0);
  const [source, setSource] = useState<Source>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [batch] = useState(randomUUID);
  const [staged, setStaged] = useState(false);
  const preview = useChatRead(
    async () => {
      if (!source || !files.length) return null;
      const result = await runAtomCommand(appAtomRegistry, providerImport, {
        environmentId,
        input: { workspaceId, provider: source, files, batch: null },
      });
      if (result._tag !== "Success")
        throw new Error(
          "Could not preview provider notes. Check that this workspace has an orchestrator.",
        );
      return { source, revision, result: result.value };
    },
    JSON.stringify([source, revision]),
  );
  const reviewed =
    preview.value?.source === source && preview.value?.revision === revision
      ? preview.value?.result
      : undefined;

  async function pick(selected: File[]) {
    setBusy(true);
    setError("");
    try {
      const accepted = selected
        .filter(
          (file) =>
            /\.md$/i.test(file.name) &&
            file.size > 0 &&
            file.size <= 65536 &&
            file.name.length <= 255,
        )
        .slice(0, 16);
      setFiles(
        await Promise.all(
          accepted.map(async (file) => ({ name: file.name, content: await file.text() })),
        ),
      );
      setDiscarded(selected.length - accepted.length);
      refresh(revision + 1);
    } catch {
      setError("Could not read the selected files.");
    }
    setBusy(false);
  }

  async function finish(importNotes: boolean) {
    setBusy(true);
    setError("");
    if (importNotes && !staged && source) {
      const result = await runAtomCommand(appAtomRegistry, providerImport, {
        environmentId,
        input: { workspaceId, provider: source, files, batch },
      }).catch(() => undefined);
      if (result?._tag !== "Success") {
        setError("Could not save provider notes for review.");
        setBusy(false);
        return;
      }
      setStaged(true);
    }
    const saved = await enable();
    setBusy(false);
    if (saved) close();
    else setError("Could not save Banneret-only mode.");
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Import learned memory?</DialogTitle>
          <DialogDescription>
            Choose Markdown files from your provider to import as proposals. Confirm proposals in
            Memory to use them.
          </DialogDescription>
        </DialogHeader>
        {(files.length > 0 || discarded > 0 || error) && (
          <DialogPanel>
            {files.length > 0 && !staged && (
              <label className="flex items-center justify-between gap-3 text-sm">
                Provider
                <select
                  className={pickerClass}
                  disabled={busy}
                  value={source ?? ""}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setSource(value === "Claude" || value === "Codex" ? value : undefined);
                    refresh(revision + 1);
                  }}
                >
                  <option value="">Choose provider</option>
                  <option>Claude</option>
                  <option>Codex</option>
                </select>
              </label>
            )}
            {!!reviewed?.proposals.length && !staged && (
              <ul
                aria-label="Provider proposals"
                className="max-h-56 space-y-3 overflow-y-auto text-sm"
              >
                {reviewed.proposals.map((note, index) => (
                  <li
                    key={JSON.stringify([note.file, note.key, index])}
                    className="min-w-0 wrap-anywhere"
                  >
                    <p className="font-medium">
                      {note.provider} · {note.file}
                    </p>
                    <p className="text-muted-foreground whitespace-pre-wrap">{note.text}</p>
                  </li>
                ))}
              </ul>
            )}
            {discarded + (reviewed?.skipped ?? 0) > 0 && (
              <p role="status" className="text-muted-foreground text-sm">
                Some files were skipped because they were unsupported, too large, or contained
                private text.
              </p>
            )}
            {staged && <p role="status">Proposals are saved for review.</p>}
            {(error || (source && preview.error)) && <p role="alert">{error || preview.error}</p>}
          </DialogPanel>
        )}
        <input
          ref={input}
          aria-label="Provider memory files"
          type="file"
          accept=".md,text/markdown"
          hidden
          multiple
          onChange={(event) => {
            const selected = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (selected.length) void pick(selected);
          }}
        />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {!staged && (
            <Button variant="outline" disabled={busy} onClick={() => void finish(false)}>
              Skip import
            </Button>
          )}
          {!staged && (
            <Button
              variant={reviewed?.proposals.length ? "outline" : "default"}
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              Choose files…
            </Button>
          )}
          {(!!reviewed?.proposals.length || staged) && (
            <Button disabled={busy} onClick={() => void finish(true)}>
              {staged ? "Enable Banneret-only" : "Import proposals"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ModeRow({
  environmentId,
  workspaceId,
  enabled,
}: {
  environmentId: EnvironmentId;
  workspaceId: string | null;
  enabled: boolean;
}) {
  const writable = useAtomValue(write.permissionAtom(environmentId));
  const revision = useMemoryModeRevision((state) => state[environmentId] ?? 0);
  const [offering, offerImport] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedLayered, setSavedLayered] = useState(false);
  const state = useChatRead(
    async () => {
      const result = await runAtomCommand(appAtomRegistry, read, {
        environmentId,
        input: { workspaceId },
      });
      if (result._tag !== "Success") throw new Error("Could not read the workspace memory mode.");
      return result.value;
    },
    JSON.stringify([enabled, revision]),
  );
  const unavailable = state.value?.unavailable;
  const notice = !enabled ? memoryOffNotice : savedLayered ? layeredNotice : unavailable;
  const mode = enabled ? state.value?.mode : layeredItem.value;
  const items = enabled ? [layeredItem, banneretOnlyItem] : [layeredItem];

  async function save(next: MemoryMode) {
    setSaving(true);
    setError("");
    const result = await runAtomCommand(appAtomRegistry, write, {
      environmentId,
      input: { workspaceId, mode: next },
    }).catch(() => undefined);
    setSaving(false);
    if (result?._tag !== "Success") {
      setError("Could not save memory mode.");
      return false;
    }
    setSavedLayered(next === "layered");
    useMemoryModeRevision.setState((current) => ({
      [environmentId]: (current[environmentId] ?? 0) + 1,
    }));
    return true;
  }

  return (
    <>
      <SettingsRow
        title="Memory mode"
        description="Banneret-only turns off the provider’s learned memory for future Hub sessions. Instruction files still load. Sessions outside the Hub keep their provider memory."
        status={error || state.error || notice}
        control={
          <Select
            items={items}
            value={mode ?? null}
            disabled={!state.value || !writable || saving || offering}
            onValueChange={(next) => {
              if (next === "banneret_only" && enabled && !unavailable) offerImport(true);
              if (next === "layered" && mode !== next) void save(next);
            }}
          >
            <SelectTrigger aria-label="Memory mode">
              <SelectValue placeholder="Loading…" />
            </SelectTrigger>
            <SelectPopup>
              {items.map(({ value, label }) => (
                <SelectItem
                  key={value}
                  value={value}
                  disabled={value === "banneret_only" && !!unavailable}
                >
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {offering && (
        <ImportOffer
          environmentId={environmentId}
          workspaceId={workspaceId}
          close={() => offerImport(false)}
          enable={() => save("banneret_only")}
        />
      )}
    </>
  );
}

export function MemoryModeSettings({
  environmentId,
  enabled,
}: {
  environmentId: EnvironmentId;
  enabled: boolean;
}) {
  const workspaces = useWorkspaces();
  const active = useScopedWorkspaceChoice();
  const [target, choose] = useState(active ?? "");
  const selected = workspaces.find(({ id }) => id === target);
  return (
    <>
      <SettingsRow
        title="Workspace"
        control={
          <select
            aria-label="Workspace"
            className={pickerClass}
            value={selected?.id ?? ""}
            onChange={(event) => choose(event.currentTarget.value)}
          >
            <option value="">{DEFAULT_WORKSPACE_LABEL}</option>
            {workspaces.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        }
      />
      <ModeRow
        key={JSON.stringify([environmentId, selected?.id])}
        environmentId={environmentId}
        workspaceId={selected?.id ?? null}
        enabled={enabled}
      />
    </>
  );
}

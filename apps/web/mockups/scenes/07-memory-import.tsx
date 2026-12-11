import { FileTextIcon } from "lucide-react";
import { useEffect } from "react";

import { MemoryPage } from "~/banneret/memoryPage/MemoryPage";
import {
  ImportMemoryFileDialog,
  ImportMemoryPreviewDialog,
  importedNotesToast,
  NoteAlsoIn,
  NoteSourceChanged,
  NoteSourceLink,
  SkipKnownNotesSetting,
} from "~/banneret/MemorySources";
import type { MemoryView } from "~/banneret/memoryView";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { Route as MemoryRoute } from "~/routes/_chat.settings.memory";
import { joinCompany } from "../company";
import { byText, Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { MACHINE, THREADS } from "../world";

const RULE_CHECKS = "Run the targeted checks before opening a pull request.";
const RULE_WORDING = "Use plain wording in screen labels.";
const FACT_NOTES = "Release notes go out on Fridays.";

const note = (key: string, kind: string, text: string, source = "added by you") => ({
  key,
  kind,
  text,
  scope: "workspace",
  source,
  trust: "confirmed",
  why: "",
  flaggedBy: "",
  reason: "",
  version: "1",
});

const view = (empty: boolean) =>
  ({
    ref: { environmentId: MACHINE, threadId: THREADS.header.id },
    counts: undefined,
    place: "Northstar",
    notes: empty
      ? []
      : [
          note("checks", "rule", RULE_CHECKS),
          note("wording", "rule", RULE_WORDING),
          note("release-day", "fact", FACT_NOTES, "imported"),
        ],
    chat: undefined,
    error: undefined,
    writable: true,
    revision: 0,
    refresh: noop,
    apply: async () => {},
    proposals: undefined,
    retarget: noop,
    add: async () => {},
    remove: async () => ({ undoId: "", expiresAt: 0 }),
    undo: async () => {},
  }) as unknown as MemoryView;

function Page({ state }: { readonly state: string }) {
  return (
    <SettingsPageContainer>
      {state === "empty" ? null : (
        <SkipKnownNotesSetting checked={state !== "off"} onCheckedChange={noop} />
      )}
      <MemoryPage title="Northstar notes" layers={["workspace"]} view={view(state === "empty")} />
    </SettingsPageContainer>
  );
}

const FILES = [
  { id: "claude", name: "CLAUDE.md", agent: "Claude", where: "this project" },
  { id: "agents", name: "AGENTS.md", agent: "Codex", where: "this project" },
  { id: "claude-mine", name: "CLAUDE.md", agent: "Claude", where: "yours · goes to Personal" },
  { id: "learned", name: "Learned memory", agent: "Claude", where: "yours · goes to Personal" },
];
const LINES = [
  { line: 3, text: "Ask before deleting a branch.", picked: true },
  { line: 5, text: "Write commit messages in the present tense.", picked: true },
  { line: 8, text: FACT_NOTES, picked: false, alreadyImported: true },
  { line: 11, text: "Prefer small pull requests.", picked: false },
];

function ImportedToast() {
  useEffect(() => {
    const id = toastManager.add(importedNotesToast(2, noop));
    return () => toastManager.close(id);
  }, []);
  return null;
}

/** The line under a note's text that says its layer and kind. */
const noteDetails = (text: string) => () => byText("p", text)?.nextElementSibling;
const newNoteButton = () => byText("button", "New note");

function Layer({ state }: { readonly state: string }) {
  const matching = state !== "off" && state !== "empty";
  return (
    <>
      <Inject anchor={newNoteButton} place="before">
        <Button size="sm" variant="outline">
          <FileTextIcon />
          Import from a file…
        </Button>
      </Inject>
      {matching ? (
        <Inject anchor={noteDetails(RULE_CHECKS)} place="after">
          <NoteAlsoIn
            agent="Claude"
            place="CLAUDE.md line 14"
            others="Codex"
            sentAnyway={state === "sentAnyway"}
            onSendAnyway={noop}
            onStopSending={noop}
          />
        </Inject>
      ) : null}
      {state === "empty" ? null : (
        <Inject anchor={noteDetails(FACT_NOTES)} place="after">
          {state === "changed" ? (
            <NoteSourceChanged
              file="AGENTS.md"
              before={FACT_NOTES}
              after="Release notes go out on Thursdays."
              onUseNew={noop}
              onKeep={noop}
            />
          ) : (
            <NoteSourceLink
              file="AGENTS.md"
              line={8}
              missing={state === "missing"}
              onUnlink={noop}
            />
          )}
        </Inject>
      )}
      <ImportMemoryFileDialog
        open={state === "choose"}
        files={FILES}
        selected="agents"
        onSelect={noop}
        onCancel={noop}
        onPreview={noop}
      />
      <ImportMemoryPreviewDialog
        open={state === "preview" || state === "stale" || state === "secret"}
        file="AGENTS.md"
        state={state === "secret" ? "secret" : state === "stale" ? "stale" : "ready"}
        lines={LINES}
        leftOut={2}
        onToggle={noop}
        onCancel={noop}
        onImport={noop}
        onReload={noop}
        onChooseAnother={noop}
      />
      {state === "imported" ? <ImportedToast /> : null}
    </>
  );
}

const scene: Scene = {
  path: () => "/settings/memory",
  setup: (state) => {
    joinCompany({ admin: true });
    MemoryRoute.update({ component: () => <Page state={state} /> });
  },
  Layer,
};
export default scene;

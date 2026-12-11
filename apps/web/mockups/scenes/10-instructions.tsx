import {
  InstructionBackups,
  InstructionsEditedCard,
  InstructionsFailedAlert,
  type InstructionsPreview,
  InstructionsPreviewDialog,
  InstructionsSection,
  type InstructionsStatus,
  UndoInstructionsDialog,
} from "~/banneret/InstructionsSettings";
import { MemoryPreferences } from "~/banneret/MemorySettings";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { Route as MemoryRoute } from "~/routes/_chat.settings.memory";
import { noop } from "../noop";
import type { Scene } from "../scene";

const PREVIEW: InstructionsPreview = {
  groups: [
    {
      title: "For every agent",
      lines: ["Run the tests before saying it's done.", "Write short commit messages."],
    },
    { title: "Only for Claude", lines: ["Use plan mode for large changes."] },
    { title: "Said twice", lines: ["Write short commit messages. (already in AGENTS.md)"] },
  ],
  files: [
    {
      title: "AGENTS.md · adds 1 line",
      diff: ["  Write short commit messages.", "+ Run the tests before saying it's done."],
    },
    {
      title: "CLAUDE.md · becomes a pointer",
      diff: [
        "- Run the tests before saying it's done.",
        "- Write short commit messages.",
        "- Use plan mode for large changes.",
        "+ Edit AGENTS.md, not this file.",
        "+ @AGENTS.md",
      ],
    },
    { title: "Claude's own rules · new file", diff: ["+ Use plan mode for large changes."] },
  ],
};

const STATUS: Record<string, InstructionsStatus> = {
  applied: "applied",
  undo: "applied",
  edited: "edited",
  undone: "undone",
};

function Page({ state }: { readonly state: string }) {
  const status = STATUS[state] ?? "off";
  return (
    <SettingsPageContainer>
      {state === "failed" ? (
        <InstructionsFailedAlert file="CLAUDE.md" onPreviewAgain={noop} />
      ) : null}
      {state === "edited" ? (
        <InstructionsEditedCard
          file="CLAUDE.md"
          added="Always show the plan before editing."
          onMove={noop}
          onKeep={noop}
          onDiscard={noop}
        />
      ) : null}
      <InstructionsSection
        status={status}
        referenceOnly={state === "reference"}
        onPreview={noop}
        onUndo={noop}
        onReferenceOnlyChange={noop}
      />
      {status === "applied" || status === "edited" ? (
        <InstructionBackups
          backups={[
            { file: "AGENTS.md", saved: "Saved today at 10:42" },
            { file: "CLAUDE.md", saved: "Saved today at 10:42" },
          ]}
          onView={noop}
        />
      ) : null}
      <MemoryPreferences />
    </SettingsPageContainer>
  );
}

const scene: Scene = {
  path: () => "/settings/memory",
  setup: (state) => {
    MemoryRoute.update({ component: () => <Page state={state} /> });
  },
  Layer: ({ state }) => (
    <>
      <InstructionsPreviewDialog
        open={state === "preview"}
        preview={PREVIEW}
        onCancel={noop}
        onApply={noop}
      />
      <UndoInstructionsDialog open={state === "undo"} onOpenChange={noop} onConfirm={noop} />
    </>
  ),
};
export default scene;

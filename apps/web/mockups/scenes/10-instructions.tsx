import {
  InstructionBackups,
  InstructionsEditedCard,
  InstructionsFailedAlert,
  type InstructionsPreview,
  InstructionsPreviewDialog,
  InstructionsSection,
  type InstructionsStatus,
  ProjectInstructionsSection,
  UndoInstructionsDialog,
} from "~/banneret/InstructionsSettings";
import { MemoryPreferences } from "~/banneret/MemorySettings";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Route as MemoryRoute } from "~/routes/_chat.settings.memory";
import { noop } from "../noop";
import type { Scene } from "../scene";

const PREVIEW: InstructionsPreview = {
  summary: "2 files change. Originals are saved first. Files in your projects are not touched.",
  sorted: "Your Claude file, sorted",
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
  inStep: "applied",
  project: "applied",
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
          agent="Claude"
          added="Always show the plan before editing."
          onMove={noop}
          onKeep={noop}
          onDiscard={noop}
        />
      ) : null}
      <InstructionsSection
        status={status}
        agents={["Claude"]}
        referenceOnly={state === "reference"}
        keepInStep={state === "inStep"}
        onPreview={noop}
        onUndo={noop}
        onKeepInStepChange={noop}
        onReferenceOnlyChange={noop}
      />
      {status === "applied" || status === "edited" ? (
        <InstructionBackups
          backups={[
            { id: "AGENTS.md", file: "AGENTS.md", saved: "Saved today at 10:42" },
            { id: "CLAUDE.md", file: "CLAUDE.md", saved: "Saved today at 10:42" },
          ]}
          onView={noop}
        />
      ) : null}
      <ProjectInstructionsSection
        status={state === "project" ? "applied" : "off"}
        agents={["Claude"]}
        referenceOnly={state === "reference"}
        picker={
          <Button size="sm" variant="outline">
            web-shop
          </Button>
        }
        onPreview={noop}
        onUndo={noop}
      />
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
      <InstructionsPreviewDialog
        open={state === "projectTracked"}
        preview={{
          ...PREVIEW,
          summary:
            "Git tracks CLAUDE.md, so the Hub writes none of this. Copy the merged text, or ask an agent to apply it.",
          sorted: "This project's Claude file, sorted",
        }}
        handOver={{ copied: false, onCopy: noop, onAsk: noop }}
        onCancel={noop}
        onApply={noop}
      />
      <UndoInstructionsDialog
        open={state === "undo"}
        files={["AGENTS.md", "CLAUDE.md"]}
        onOpenChange={noop}
        onConfirm={noop}
      />
    </>
  ),
};
export default scene;

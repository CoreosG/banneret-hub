// Banneret Hub: what the Instructions settings say about a machine's answer.
import type {
  InstructionsChange,
  InstructionsDrift,
  InstructionsError,
  InstructionsPreviewView,
  InstructionsView,
} from "@t3tools/contracts";

import type { InstructionsPreview, InstructionsStatus } from "./InstructionsSettings";
import { lineDiff } from "./lineDiff";

/** "Claude", "Claude and Codex", "Claude, Codex and OpenCode". */
export function named(names: ReadonlyArray<string>) {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function followers(agents: ReadonlyArray<string>) {
  if (agents.length === 0) return "";
  return agents.length === 1
    ? `${agents[0]}'s file points to it.`
    : `Your ${named(agents)} files follow it.`;
}

export const sectionStatus = (view: InstructionsView): InstructionsStatus =>
  view.state === "applied" && view.drift.length ? "edited" : view.state;

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function changeTitle(change: InstructionsChange, diff: ReadonlyArray<string>) {
  const adds = `adds ${counted(
    diff.filter((line) => line.startsWith("+ ") && line.trim() !== "+").length,
    "line",
  )}`;
  const what =
    change.kind === "pointer"
      ? "becomes a pointer"
      : change.before === null
        ? "new file"
        : change.kind === "copy"
          ? change.before.includes("<!-- banneret:copy ")
            ? "copy updated"
            : "gets a copy"
          : adds;
  return `${change.label} · ${what}`;
}

const SKIPPED: Record<InstructionsPreviewView["skipped"][number]["reason"], string> = {
  protected: "is left alone: it is linked, tracked by a repository or managed.",
  unsafe: "is left alone: it looks like it holds a password or key, or it is too large.",
  no_file: "reads no personal instructions file, so there is nothing to write for it.",
  unknown: "is left alone: the Hub doesn't know enough about its files.",
};

/** `project`: the files are one project's own, so a repository may track them. */
export function previewModel(
  preview: InstructionsPreviewView,
  project = false,
): InstructionsPreview {
  const changed = preview.files.filter((file) => file.before !== null).length;
  const created = preview.files.length - changed;
  const summary = changed
    ? `${counted(changed, "file")} ${changed === 1 ? "changes" : "change"}. Originals are saved first.`
    : created
      ? `${counted(created, "new file")}.`
      : "No file needs to change.";
  const groups = [
    { title: "For every agent", lines: preview.shared },
    ...preview.only.map(({ agent, lines }) => ({ title: `Only for ${agent}`, lines })),
    { title: "Said twice", lines: preview.twice.map((line) => `${line} (already in AGENTS.md)`) },
  ].filter((group) => group.lines.length > 0);
  return {
    summary: `${summary} ${
      project
        ? "Nothing is committed: review the change in git."
        : "Files in your projects are not touched."
    }`,
    ...(preview.merged.length &&
      groups.length && {
        sorted: `${project ? "This project's" : "Your"} ${named(preview.merged)} ${preview.merged.length === 1 ? "file" : "files"}, sorted`,
      }),
    groups: preview.merged.length ? groups : [],
    files: preview.files.map((file) => {
      const diff = lineDiff(file.before ?? "", file.after);
      return { title: changeTitle(file, diff), diff };
    }),
    notes: preview.skipped.map(
      ({ label, reason }) =>
        `${label} ${project && reason === "protected" ? "is left alone: it is linked or managed." : SKIPPED[reason]}`,
    ),
  };
}

/** "Saved today at 10:42", or the day for an older one. */
export function savedLabel(savedAt: string, now: Date) {
  const saved = new Date(savedAt);
  if (saved.toDateString() === now.toDateString())
    return `Saved today at ${saved.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return `Saved ${saved.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
}

/** What to say about a followed file that has no card of its own. */
export function driftNotice(
  drift: Exclude<InstructionsDrift["state"], "edited">,
  file: string,
  agent: string,
  project = false,
) {
  switch (drift) {
    case "missing":
      return {
        title: `${file} was deleted`,
        description: "Preview and apply again to put it back, or leave it.",
        action: "Preview changes",
      };
    case "behind":
      return {
        title: `${file} is behind AGENTS.md`,
        description: `Update it to give ${agent} your latest instructions.`,
        action: "Update",
      };
    case "hidden":
      return {
        title: `${agent} isn't reading ${file}`,
        description: "An override file beside it is read instead. Remove that file yourself.",
      };
    case "protected":
      return {
        title: `${file} can't be written`,
        description: project
          ? "It is now linked or managed, so it is left alone."
          : "It is now linked, tracked by a repository or managed, so it is left alone.",
      };
    case "source_missing":
      return {
        title: "AGENTS.md is missing or empty",
        description: "Nothing is written until it is back. Restore it, or undo.",
      };
  }
}

export function problemText(reason: InstructionsError["reason"], project = false) {
  switch (reason) {
    case "stale":
      return "Your files changed in the meantime. Preview again.";
    case "refused":
      return "This computer is marked reference only, so nothing can be written to it.";
    case "empty":
      return `There are no instructions yet. Write some in AGENTS.md in ${project ? "the project" : "your home folder"}, then preview.`;
    case "failed":
      return "Your instruction files couldn't be read or written.";
  }
}

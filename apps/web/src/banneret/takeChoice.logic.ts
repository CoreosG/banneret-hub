// Banneret Hub: what the Take dialog asks and says. Three choices: Send to my orchestrator, Start working here
// (a project, a folder or a new folder, with a model), and Just claim it. The dialog opens on the one used last in
// this workspace on this device; the server keeps that, and nothing goes to the relay. Pure, so the words and the
// choice sent are tested without a screen.
import type { ModelSelection, TakeChoice, TaskLeaseResult } from "@t3tools/contracts";

export type TakeKind = TakeChoice["kind"];

export const TAKE_KINDS: ReadonlyArray<TakeKind> = [
  "send_to_orchestrator",
  "start_here",
  "claim_only",
];

export const TAKE_WORDS: Readonly<
  Record<TakeKind, { title: string; text: string; button: string }>
> = {
  send_to_orchestrator: {
    title: "Send to my orchestrator",
    text: "It gets the task, the last release note and the context, and decides who picks it up.",
    button: "Send",
  },
  start_here: {
    title: "Start working here",
    text: "Open a new chat in a project or folder, with the hand-off note, the branch and the context loaded. The first turn starts at once.",
    button: "Start",
  },
  claim_only: {
    title: "Just claim it",
    text: "Mark it yours on the tracker. Nothing is sent or started.",
    button: "Claim",
  },
};

/** Where Start working here opens a chat: one of the machine's projects, or a folder made for it. */
export type PlaceDraft =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "new_folder"; readonly name: string };

export interface TakeDraft {
  readonly kind: TakeKind;
  readonly place: PlaceDraft;
  /** Absent: the model a new thread starts with. */
  readonly model: ModelSelection | null;
}

const NO_PLACE: PlaceDraft = { kind: "project", projectId: "" };

/** The choice the dialog opens on: the last one used, else today's behaviour: send to the orchestrator when offered. */
export function draftFrom(last: TakeChoice | null, sendOffered: boolean): TakeDraft {
  if (last?.kind === "start_here")
    return {
      kind: "start_here",
      place:
        last.place.kind === "project"
          ? { kind: "project", projectId: last.place.projectId }
          : last.place.kind === "new_folder"
            ? { kind: "new_folder", name: last.place.name }
            : NO_PLACE,
      model: last.model ?? null,
    };
  if (last?.kind === "send_to_orchestrator" && sendOffered)
    return { kind: "send_to_orchestrator", place: NO_PLACE, model: null };
  if (last === null && sendOffered)
    return { kind: "send_to_orchestrator", place: NO_PLACE, model: null };
  return { kind: "claim_only", place: NO_PLACE, model: null };
}

/** A folder name the server takes: 1 to 100 characters, no separators. */
export const validFolderName = (name: string) => /^[^/\\\0]{1,100}$/.test(name.trim());

/** The choice to send, or null while Start working here is missing its place. */
export function toChoice(draft: TakeDraft, machine?: string): TakeChoice | null {
  switch (draft.kind) {
    case "send_to_orchestrator":
      return { kind: "send_to_orchestrator" };
    case "claim_only":
      return { kind: "claim_only" };
    case "start_here": {
      const { place } = draft;
      if (place.kind === "project" && place.projectId === "") return null;
      if (place.kind === "new_folder" && !validFolderName(place.name)) return null;
      return {
        kind: "start_here",
        place:
          place.kind === "project"
            ? { kind: "project", projectId: place.projectId as never }
            : { kind: "new_folder", name: place.name.trim() },
        ...(draft.model ? { model: draft.model } : {}),
        ...(machine ? { machine: machine as never } : {}),
      };
    }
  }
}

/** What Start working here opens, in plain lines. */
export function whatOpens(input: {
  readonly where: string;
  readonly machine: string | null;
  readonly branch: string | null;
}): string[] {
  return [
    `A new chat in ${input.where}`,
    input.branch
      ? `The hand-off note, branch ${input.branch} and context already loaded`
      : "The hand-off note and context already loaded",
    "The first turn starts now",
    ...(input.machine ? [`On ${input.machine}`] : []),
  ];
}

export interface TakeLine {
  readonly text: string;
  readonly tone: "ok" | "warn";
}

/** The line a take leaves on the card: what happened to the task, or why nothing did. Null before any choice. */
export function takeLine(
  result: Pick<TaskLeaseResult, "destination" | "handoffFailure">,
): TakeLine | null {
  switch (result.handoffFailure) {
    case "no_orchestrator":
      return {
        tone: "warn",
        text: "You have no orchestrator in this workspace yet. Nothing was sent. You can still start working here or just claim it.",
      };
    case "no_model":
      return {
        tone: "warn",
        text: "This machine has no model to start a chat with. Nothing was started. You can pick a model, or just claim it.",
      };
    case "no_place":
      return {
        tone: "warn",
        text: "That folder could not be opened or made. Nothing was started. Pick another place, or just claim it.",
      };
    default:
      break;
  }
  const destination = result.destination;
  if (destination === undefined) return null;
  switch (destination.kind) {
    case "sent":
      return {
        tone: "ok",
        text: "Sent to your orchestrator. It has the task, the last release note and the context.",
      };
    case "started":
      return {
        tone: "ok",
        text: `Started in ${destination.projectTitle}. A new chat has the hand-off note and the branch; its first turn is running.`,
      };
    case "claimed":
      return {
        tone: "ok",
        text: "Claimed. Nothing was started. The task is yours on the tracker.",
      };
  }
}

import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import {
  HANDOFF_NO_PROJECT,
  handoffNewProjectId,
  handoffNewProjectName,
  type AuthMcpClientAccess,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
  type ThreadHandoffProjectChoice,
  type ProjectId,
} from "@t3tools/contracts";
import { foldSearchText } from "@t3tools/shared/path";

import type { LinkableMachine } from "./linkRequest.ts";

export type HandoffRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "handoff_request" }
>;

export type HandoffRequestDisplay =
  | { readonly kind: "pending" }
  /** Inherited by a fork: only the thread that asked can move. */
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | { readonly kind: "answered"; readonly accepted: boolean; readonly label: string };

export function handoffRequestDisplay(
  item: Pick<HandoffRequestItem, "handoffStatus" | "acceptedLabel">,
  visibility: "local" | "inherited" | "synthetic",
  resolve: M = mFallback,
): HandoffRequestDisplay {
  switch (item.handoffStatus) {
    case "pending":
      return visibility === "local"
        ? { kind: "pending" }
        : { kind: "pending-elsewhere", label: resolve(msg("Waiting in the original thread")) };
    case "accepted":
      return {
        kind: "answered",
        accepted: true,
        label:
          item.acceptedLabel === undefined
            ? resolve(msg("Accepted"))
            : resolve(msg`Accepted for ${{ machine: item.acceptedLabel }}`),
      };
    case "declined":
      return { kind: "answered", accepted: false, label: resolve(msg("Declined")) };
    case "cancelled":
      return { kind: "answered", accepted: false, label: resolve(msg("Closed")) };
  }
}

/** What a link made from the move card lets agents here do there, until the user picks. */
export const HANDOFF_LINK_DEFAULT_ACCESS: AuthMcpClientAccess = "approval-required";

/**
 * Machines the card offers to link before moving. Banneret Hub offers none: a hand-off lists only
 * linked machines, so one the user unlinked stays out of it.
 */
export const handoffLinkCandidates = (
  _machines: ReadonlyArray<LinkableMachine>,
): ReadonlyArray<LinkableMachine> => [];

/**
 * One entry per machine name: a machine linked again under a new id leaves its old link behind.
 * An entry that can take the thread hides its namesakes that cannot.
 */
export const uniqueHandoffOptions = <
  Option extends {
    readonly label: string;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
): ReadonlyArray<Option> => {
  const eligible = (option: Option) =>
    option.reason === null || option.projectSelectionRequired === true;
  return options.filter((option) => {
    if (eligible(option)) return true;
    const namesakes = options.filter((other) => other.label === option.label);
    return !namesakes.some(eligible) && namesakes[0] === option;
  });
};

/**
 * The machine the card starts on: the user's pick, else the agent's suggestion, while it can
 * take the thread. With neither the choice starts blank, since the card may also offer machines
 * to link.
 */
export const handoffRequestTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  wanted: EnvironmentId | null | undefined,
): Option | undefined =>
  options.find(
    (option) =>
      option.environmentId === wanted &&
      (option.reason === null || option.projectSelectionRequired),
  );

/**
 * The projects offered on the machine a thread moves to: the ones that machine listed, then any
 * others this client knows there. A list that holds No project is that machine's whole list, so
 * nothing is added: this client's copy may be stale, and holds No project under its own id. A list
 * marked `complete` gets nothing added either: the others would be refused.
 */
export const handoffProjectCandidates = <Known extends KnownProject>(
  listed: ReadonlyArray<ThreadHandoffProjectChoice> | undefined,
  known: ReadonlyArray<Known>,
  complete = false,
): ReadonlyArray<ThreadHandoffProjectChoice> => {
  if (listed === undefined) return withOneNoProject(known);
  if (complete || listed.some((project) => project.id === HANDOFF_NO_PROJECT)) return listed;
  return [
    ...listed,
    ...withOneNoProject(known).filter((project) => !listed.some(({ id }) => id === project.id)),
  ];
};

type KnownProject = ThreadHandoffProjectChoice & {
  readonly isScratch?: true | undefined;
  readonly legacyScratch?: true | undefined;
};

/**
 * A machine can hold several No project folders, such as T3 Code's old one. They are offered as the
 * one No project: a move naming a folder's own id would unpack the code into its root.
 */
const withOneNoProject = (
  projects: ReadonlyArray<KnownProject>,
): ReadonlyArray<ThreadHandoffProjectChoice> => {
  const others = projects.filter((project) => !project.isScratch && !project.legacyScratch);
  return others.length === projects.length
    ? projects
    : [...others, { id: HANDOFF_NO_PROJECT, title: mFallback(msg("No project")) }];
};

/** The destinations a typed filter leaves, by name or path. A new project is always offered. */
export const filterHandoffProjects = <Choice extends ThreadHandoffProjectChoice>(
  choices: ReadonlyArray<Choice>,
  query: string,
  titleOf: (choice: Choice) => string,
): ReadonlyArray<Choice> => {
  const needle = foldSearchText(query.trim());
  if (needle === "") return choices;
  return choices.filter(
    (choice) =>
      handoffNewProjectName(choice.id) !== null ||
      foldSearchText(`${titleOf(choice)}\n${choice.workspaceRoot ?? ""}`).includes(needle),
  );
};

/** What to send for a picked destination: a new project goes by the name the person gave it. */
export const handoffChoiceId = (picked: ProjectId, typedName: string | undefined): ProjectId => {
  const offered = handoffNewProjectName(picked);
  return offered === null ? picked : handoffNewProjectId(typedName?.trim() || offered);
};

// Banneret Hub: what a switch would move, as a pure function of facts the ports read. The target
// is chosen by the caller (the first usable fallback); this only sorts projects and chats.
import type { ModelSelection, UsageSwitchOptions, UsageSwitchPreview } from "@t3tools/contracts";

export interface PlanProject {
  readonly id: string;
  readonly title: string;
  /** What new chats in the project start on: its own default, else the machine's. */
  readonly effective: ModelSelection | null;
}
export interface PlanRecipe {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly own: ModelSelection;
}
export interface PlanThread {
  readonly id: string;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly running: boolean;
  readonly orchestrator: boolean;
}

export function planSwitch(input: {
  readonly target: ModelSelection | null;
  readonly accountInstances: ReadonlySet<string>;
  readonly options: UsageSwitchOptions;
  readonly projects: ReadonlyArray<PlanProject>;
  readonly threads: ReadonlyArray<PlanThread>;
  readonly recipes?: ReadonlyArray<PlanRecipe>;
}): UsageSwitchPreview {
  const { accountInstances, options } = input;
  const onAccount = (selection: ModelSelection | null) =>
    selection !== null && accountInstances.has(selection.instanceId);
  const chats: Array<UsageSwitchPreview["chats"][number]> = [];
  const staying: Array<UsageSwitchPreview["staying"][number]> = [];
  for (const thread of input.threads) {
    if (!onAccount(thread.modelSelection)) continue;
    const base = { threadId: thread.id, title: thread.title };
    // The orchestrator has its own option; every other chat follows the running-chats option.
    const moves = thread.orchestrator ? options.orchestrator : options.runningChats;
    if (moves) chats.push({ ...base, when: thread.running ? "after_turn" : "now" });
    else staying.push({ ...base, reason: thread.orchestrator ? "orchestrator" : "chats_off" });
  }
  const listed = {
    target: input.target,
    projects: input.projects
      .filter((project) => onAccount(project.effective))
      .map(({ id, title }) => ({ projectId: id, title })),
    ...(input.recipes && {
      recipes: input.recipes
        .filter((recipe) => onAccount(recipe.own))
        .map(({ id, title }) => ({ recipeId: id, title })),
    }),
    chats,
    staying,
  };
  return { id: previewId(listed), ...listed };
}

/** A short stable name for what a preview lists (FNV-1a), so an approval can name the preview it saw. */
function previewId(listed: Omit<UsageSwitchPreview, "id">): string {
  const text = JSON.stringify(listed);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Whether a preview has nothing to move. */
export const isEmptyPlan = (preview: UsageSwitchPreview) =>
  preview.projects.length === 0 && preview.chats.length === 0 && !preview.recipes?.length;

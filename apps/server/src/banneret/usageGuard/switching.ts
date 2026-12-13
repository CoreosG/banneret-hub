// Banneret Hub: the moves of a switch, behind ports so the rules test without a database. A switch
// moves a workspace's projects (their own default model) and, when asked, its chats. Each move is
// written down before and after it lands, so a restart resumes or finishes what was started, and
// Undo puts back only what moved, and only where nobody has changed it since.
import type {
  ModelSelection,
  UsageGuardWorkspaceSettings,
  UsageSwitchPreview,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Moved } from "./evaluate.ts";
import { planSwitch, type PlanProject, type PlanRecipe, type PlanThread } from "./switchPlan.ts";

export interface PortProject extends PlanProject {
  /** The project's own default, null when it inherits the machine's. Undo restores this. */
  readonly own: ModelSelection | null;
}
export interface SwitchPorts {
  readonly recipes?: (workspaceId: string) => Effect.Effect<ReadonlyArray<PlanRecipe>>;
  readonly switchRecipe?: (input: {
    workspaceId: string;
    recipeId: string;
    projectId: string;
    before: ModelSelection;
    after: ModelSelection;
    key: string;
  }) => Effect.Effect<boolean>;
  readonly projects: (workspaceId: string) => Effect.Effect<ReadonlyArray<PortProject>>;
  /** The workspace's own chats only: never one that is linked, shared with a guest or delegated. */
  readonly threads: (workspaceId: string) => Effect.Effect<ReadonlyArray<PlanThread>>;
  /** False when the project could not be changed. */
  readonly setProjectDefault: (
    projectId: string,
    selection: ModelSelection | null,
    key: string,
  ) => Effect.Effect<boolean>;
  /** T3's provider switch for one thread. False when it refused. */
  readonly switchThread: (
    threadId: string,
    selection: ModelSelection,
    key: string,
  ) => Effect.Effect<boolean>;
  /** The provider can take work now: enabled, signed in, not out of usage. */
  readonly usable: (selection: ModelSelection) => Effect.Effect<boolean>;
  /** The saved fallback model, as the list's start when a workspace has none of its own. */
  readonly defaultFallbacks: Effect.Effect<ReadonlyArray<ModelSelection>>;
}

const optionsKey = (selection: ModelSelection) =>
  JSON.stringify(
    [...(selection.options ?? [])]
      .map((option) => [option.id, option.value] as const)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

/** The whole selection: provider, model and options such as reasoning effort. */
const sameSelection = (left: ModelSelection | null, right: ModelSelection | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    optionsKey(left) === optionsKey(right));

type Settings = Pick<UsageGuardWorkspaceSettings, "fallbacks" | "options">;

/** The plan for a workspace now: the first usable fallback off the account, and what it would move. */
export const previewFor = Effect.fn("UsageGuard.previewFor")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly settings: Settings;
  readonly accountInstances: ReadonlySet<string>;
  readonly pinned?: boolean;
  /** The guard itself holds this fallback in this workspace. */
  readonly held: (selection: ModelSelection) => Effect.Effect<boolean>;
}) {
  const { ports, accountInstances } = input;
  const list = input.pinned
    ? []
    : input.settings.fallbacks.length
      ? input.settings.fallbacks
      : yield* ports.defaultFallbacks;
  let target: ModelSelection | null = null;
  for (const candidate of list) {
    if (accountInstances.has(candidate.instanceId)) continue;
    if ((yield* ports.usable(candidate)) && !(yield* input.held(candidate))) {
      target = candidate;
      break;
    }
  }
  return planSwitch({
    target,
    accountInstances,
    options: input.settings.options,
    projects: yield* ports.projects(input.workspaceId),
    threads: yield* ports.threads(input.workspaceId),
    ...(ports.recipes ? { recipes: yield* ports.recipes(input.workspaceId) } : {}),
  });
});

/** The moves a preview lists, each still to be done, with what each was before. */
export const plannedMoves = Effect.fn("UsageGuard.plannedMoves")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly preview: UsageSwitchPreview;
}) {
  const projects = new Map(
    (yield* input.ports.projects(input.workspaceId)).map((project) => [project.id, project]),
  );
  const threads = new Map(
    (yield* input.ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  const recipes =
    input.ports.recipes && input.preview.recipes?.length
      ? new Map(
          (yield* input.ports.recipes(input.workspaceId)).map((recipe) => [recipe.id, recipe]),
        )
      : undefined;
  return {
    ...(recipes && {
      recipes: input.preview.recipes!.flatMap(({ recipeId }) => {
        const recipe = recipes.get(recipeId);
        return recipe
          ? [
              {
                recipeId,
                projectId: recipe.projectId,
                previous: recipe.own,
                state: "planned" as const,
              },
            ]
          : [];
      }),
    }),
    projects: input.preview.projects.flatMap((entry) => {
      const project = projects.get(entry.projectId);
      return project
        ? [{ projectId: entry.projectId, previous: project.own, state: "planned" as const }]
        : [];
    }),
    chats: input.preview.chats.flatMap((entry) => {
      const thread = threads.get(entry.threadId);
      return thread
        ? [{ threadId: entry.threadId, previous: thread.modelSelection, state: "planned" as const }]
        : [];
    }),
  } satisfies Moved;
});

const replaceAt = <T>(list: ReadonlyArray<T>, index: number, value: T) =>
  list.map((entry, at) => (at === index ? value : entry));

const withProjects = (moved: Moved, projects: Moved["projects"]): Moved => ({ ...moved, projects });

type Checkpoint = (moved: Moved) => Effect.Effect<void>;

/** Switches one chat that may still be waiting for its turn. Skips it when it is no longer the one previewed. */
const switchChat = Effect.fn("UsageGuard.switchChat")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly entry: Moved["chats"][number];
  readonly threads: ReadonlyMap<string, PlanThread>;
  readonly target: ModelSelection;
  readonly key: string;
  /** A running chat waits for its turn to end. */
  readonly deferRunning: boolean;
}): Effect.fn.Return<Moved["chats"][number]> {
  const { entry } = input;
  const thread = input.threads.get(entry.threadId);
  // The thread may have moved to another workspace, been archived, or been changed by a person.
  if (!thread) return { ...entry, state: "skipped", reason: "no_longer_in_workspace" };
  if (!sameSelection(thread.modelSelection, entry.previous))
    return { ...entry, state: "skipped", reason: "model_changed" };
  if (input.deferRunning && thread.running) return { ...entry, state: "pending" };
  return (yield* input.ports.switchThread(entry.threadId, input.target, input.key))
    ? { ...entry, state: "switched" }
    : { ...entry, state: "failed", reason: "switch_refused" };
});

/** Does every move still marked planned, writing each result down as it lands. */
export const runMoves = Effect.fn("UsageGuard.runMoves")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly moved: Moved;
  readonly target: ModelSelection;
  readonly key: string;
  readonly checkpoint: Checkpoint;
}) {
  const { ports, target, key } = input;
  let moved = input.moved;
  for (const [index, entry] of moved.projects.entries()) {
    if (entry.state !== "planned") continue;
    const ok = yield* ports.setProjectDefault(entry.projectId, target, key);
    moved = withProjects(
      moved,
      replaceAt(moved.projects, index, { ...entry, state: ok ? "done" : "failed" }),
    );
    yield* input.checkpoint(moved);
  }
  if (ports.switchRecipe) {
    for (const [index, entry] of (moved.recipes ?? []).entries()) {
      if (entry.state !== "planned") continue;
      const ok = yield* ports.switchRecipe({
        workspaceId: input.workspaceId,
        recipeId: entry.recipeId,
        projectId: entry.projectId,
        before: entry.previous,
        after: target,
        key,
      });
      moved = {
        ...moved,
        recipes: replaceAt(moved.recipes!, index, { ...entry, state: ok ? "done" : "skipped" }),
      };
      yield* input.checkpoint(moved);
    }
  }
  const threads = new Map(
    (yield* ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  for (const [index, entry] of moved.chats.entries()) {
    if (entry.state !== "planned") continue;
    const next = yield* switchChat({
      ports,
      workspaceId: input.workspaceId,
      entry,
      threads,
      target,
      key,
      deferRunning: true,
    });
    moved = { ...moved, chats: replaceAt(moved.chats, index, next) };
    yield* input.checkpoint(moved);
  }
  return moved;
});

/** A running chat's turn has ended: it switches now, unless it moved or a person changed its model. */
export const settlePending = Effect.fn("UsageGuard.settle")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly moved: Moved;
  readonly target: ModelSelection;
  readonly threadId: string;
  readonly key: string;
}) {
  const index = input.moved.chats.findIndex(
    (chat) => chat.threadId === input.threadId && chat.state === "pending",
  );
  if (index < 0) return input.moved;
  const threads = new Map(
    (yield* input.ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  const next = yield* switchChat({
    ports: input.ports,
    workspaceId: input.workspaceId,
    entry: input.moved.chats[index]!,
    threads,
    target: input.target,
    key: input.key,
    deferRunning: false,
  });
  return { ...input.moved, chats: replaceAt(input.moved.chats, index, next) } satisfies Moved;
});

/**
 * Puts back what the switch moved, one move at a time, writing each result down. A project or chat
 * someone has changed since keeps its new model. A restore that fails stays on the record.
 */
export const undoMoves = Effect.fn("UsageGuard.undo")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly moved: Moved;
  readonly target: ModelSelection;
  readonly key: string;
  readonly checkpoint: Checkpoint;
}) {
  const { ports, target, key } = input;
  let moved = input.moved;
  const projects = new Map(
    (yield* ports.projects(input.workspaceId)).map((project) => [project.id, project]),
  );
  for (const [index, entry] of moved.projects.entries()) {
    if (entry.state !== "done" || entry.undo !== undefined) continue;
    const current = projects.get(entry.projectId);
    const undo =
      !current || !sameSelection(current.own, target)
        ? ("kept" as const)
        : (yield* ports.setProjectDefault(entry.projectId, entry.previous, key))
          ? ("restored" as const)
          : ("failed" as const);
    moved = withProjects(moved, replaceAt(moved.projects, index, { ...entry, undo }));
    yield* input.checkpoint(moved);
  }
  if (ports.switchRecipe) {
    for (const [index, entry] of (moved.recipes ?? []).entries()) {
      if (entry.state !== "done" || entry.undo !== undefined) continue;
      const restored = yield* ports.switchRecipe({
        workspaceId: input.workspaceId,
        recipeId: entry.recipeId,
        projectId: entry.projectId,
        before: target,
        after: entry.previous,
        key,
      });
      moved = {
        ...moved,
        recipes: replaceAt(moved.recipes!, index, {
          ...entry,
          undo: restored ? "restored" : "kept",
        }),
      };
      yield* input.checkpoint(moved);
    }
  }
  const threads = new Map(
    (yield* ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  for (const [index, entry] of moved.chats.entries()) {
    if (entry.undo !== undefined) continue;
    if (entry.state === "pending" || entry.state === "planned") {
      // It never moved: its turn has not ended. Nothing to put back.
      moved = {
        ...moved,
        chats: replaceAt(moved.chats, index, {
          ...entry,
          state: "skipped",
          reason: "undone_first",
          undo: "kept",
        }),
      };
      yield* input.checkpoint(moved);
      continue;
    }
    if (entry.state !== "switched") continue;
    const current = threads.get(entry.threadId);
    const undo =
      !current || !sameSelection(current.modelSelection, target)
        ? ("kept" as const)
        : (yield* ports.switchThread(entry.threadId, entry.previous, key))
          ? ("restored" as const)
          : ("failed" as const);
    moved = { ...moved, chats: replaceAt(moved.chats, index, { ...entry, undo }) };
    yield* input.checkpoint(moved);
  }
  return moved;
});

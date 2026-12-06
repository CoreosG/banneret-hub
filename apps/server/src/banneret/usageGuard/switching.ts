// Banneret Hub: the moves of a switch, behind ports so the rules test without a database. A switch
// moves a workspace's projects (their own default model) and, when asked, its chats. It records what
// it moved, and Undo puts back only those, and only where nobody has changed them since.
import type { ModelSelection, UsageGuardWorkspaceSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Moved } from "./evaluate.ts";
import { planSwitch, type PlanProject, type PlanThread } from "./switchPlan.ts";

export interface PortProject extends PlanProject {
  /** The project's own default, null when it inherits the machine's. Undo restores this. */
  readonly own: ModelSelection | null;
}
export interface SwitchPorts {
  readonly projects: (workspaceId: string) => Effect.Effect<ReadonlyArray<PortProject>>;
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

export const sameSelection = (left: ModelSelection | null, right: ModelSelection | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.instanceId === right.instanceId &&
    left.model === right.model);

type Settings = Pick<UsageGuardWorkspaceSettings, "fallbacks" | "options">;

/** The plan for a workspace now: the first usable fallback off the account, and what it would move. */
export const previewFor = Effect.fn("UsageGuard.previewFor")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly settings: Settings;
  readonly accountInstances: ReadonlySet<string>;
  /** The guard itself holds this fallback in this workspace. */
  readonly held: (selection: ModelSelection) => Effect.Effect<boolean>;
}) {
  const { ports, accountInstances } = input;
  const list = input.settings.fallbacks.length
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
  });
});

/** Moves what the preview lists to its target, and returns what actually moved. */
export const applyPreview = Effect.fn("UsageGuard.apply")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly preview: ReturnType<typeof planSwitch>;
  readonly key: string;
}) {
  const { ports, preview, key } = input;
  const target = preview.target;
  if (target === null) return { projects: [], chats: [] } satisfies Moved;
  const projects = new Map(
    (yield* ports.projects(input.workspaceId)).map((project) => [project.id, project]),
  );
  const threads = new Map(
    (yield* ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  const moved: { projects: Moved["projects"][number][]; chats: Moved["chats"][number][] } = {
    projects: [],
    chats: [],
  };
  for (const entry of preview.projects) {
    const project = projects.get(entry.projectId);
    if (project && (yield* ports.setProjectDefault(entry.projectId, target, key)))
      moved.projects.push({ projectId: entry.projectId, previous: project.own });
  }
  for (const entry of preview.chats) {
    const thread = threads.get(entry.threadId);
    if (!thread) continue;
    // A turn still running keeps its model until it ends; then the thread switches (settlePending).
    if (entry.when === "after_turn" && thread.running) {
      moved.chats.push({
        threadId: entry.threadId,
        previous: thread.modelSelection,
        state: "pending",
      });
    } else if (yield* ports.switchThread(entry.threadId, target, key)) {
      moved.chats.push({
        threadId: entry.threadId,
        previous: thread.modelSelection,
        state: "switched",
      });
    }
  }
  return moved satisfies Moved;
});

/** A running chat's turn has ended: switch it now. */
export const settlePending = Effect.fn("UsageGuard.settle")(function* (input: {
  readonly ports: SwitchPorts;
  readonly moved: Moved;
  readonly target: ModelSelection;
  readonly threadId: string;
  readonly key: string;
}) {
  const entry = input.moved.chats.find(
    (chat) => chat.threadId === input.threadId && chat.state === "pending",
  );
  if (!entry) return input.moved;
  const ok = yield* input.ports.switchThread(input.threadId, input.target, input.key);
  return {
    ...input.moved,
    chats: input.moved.chats.flatMap((chat) =>
      chat !== entry ? [chat] : ok ? [{ ...chat, state: "switched" as const }] : [],
    ),
  } satisfies Moved;
});

/**
 * Puts back what the switch moved. A project or chat someone has changed since keeps its new model.
 * A chat still waiting for its turn is simply dropped from the list.
 */
export const undoMoved = Effect.fn("UsageGuard.undo")(function* (input: {
  readonly ports: SwitchPorts;
  readonly workspaceId: string;
  readonly moved: Moved;
  readonly target: ModelSelection;
  readonly key: string;
}) {
  const { ports, moved, target, key } = input;
  const projects = new Map(
    (yield* ports.projects(input.workspaceId)).map((project) => [project.id, project]),
  );
  const threads = new Map(
    (yield* ports.threads(input.workspaceId)).map((thread) => [thread.id, thread]),
  );
  let restored = 0;
  let kept = 0;
  for (const entry of moved.projects) {
    const current = projects.get(entry.projectId);
    if (current && sameSelection(current.own, target)) {
      if (yield* ports.setProjectDefault(entry.projectId, entry.previous, key)) restored += 1;
    } else kept += 1;
  }
  for (const entry of moved.chats) {
    if (entry.state === "pending") continue;
    const current = threads.get(entry.threadId);
    if (current && sameSelection(current.modelSelection, target)) {
      if (yield* ports.switchThread(entry.threadId, entry.previous, key)) restored += 1;
    } else kept += 1;
  }
  return { restored, kept };
});

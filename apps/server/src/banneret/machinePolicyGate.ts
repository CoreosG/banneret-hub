// Banneret Hub: where the turn path, text generation and the worktree commands ask what a company's
// signed machine policy forbids in its workspace. Installed by safeguards.ts; with no company limit
// nothing is refused. These only ever add a refusal, so the machine's own managed policy still
// applies in full.
import type { ModelSelection, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/** Why a provider may not write text here; null when it may. */
type TextRefusal = (instanceId: ProviderInstanceId) => string | null;
const anyProvider: TextRefusal = () => null;

export interface MachinePolicyGate {
  /** Why this turn may not start; null when it may. */
  readonly turn: (turn: {
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<string | null>;
  /** Which providers may write this project's titles, commit messages and other text. */
  readonly text: (projectId: ProjectId | null | undefined) => Effect.Effect<TextRefusal>;
  /** The same for a question that names a workspace and no project; null is none. */
  readonly workspace: (workspaceId: string | null) => Effect.Effect<TextRefusal>;
  /** Why this project's `worktreeLayout` commands may not run; null when they may. */
  readonly layoutCommands: (projectId: ProjectId) => Effect.Effect<string | null>;
}

let gate: MachinePolicyGate | undefined;

export const installMachinePolicyGate = (next: MachinePolicyGate) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      gate = next;
    }),
    () =>
      Effect.sync(() => {
        if (gate === next) gate = undefined;
      }),
  );

export const machinePolicyTurnRefusal: MachinePolicyGate["turn"] = (turn) =>
  Effect.suspend(() => gate?.turn(turn) ?? Effect.succeed(null));

export const machinePolicyTextRefusal: MachinePolicyGate["text"] = (projectId) =>
  Effect.suspend(() => gate?.text(projectId) ?? Effect.succeed(anyProvider));

export const machinePolicyWorkspaceRefusal: MachinePolicyGate["workspace"] = (workspaceId) =>
  Effect.suspend(() => gate?.workspace(workspaceId) ?? Effect.succeed(anyProvider));

export const machinePolicyLayoutRefusal: MachinePolicyGate["layoutCommands"] = (projectId) =>
  Effect.suspend(() => gate?.layoutCommands(projectId) ?? Effect.succeed(null));

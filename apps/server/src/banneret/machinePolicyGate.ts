// Banneret Hub: where the turn path and the worktree commands ask what a company's signed machine
// policy forbids in its workspace. Installed by safeguards.ts; with no company limit both answer
// null. These only ever add a refusal, so the machine's own managed policy still applies in full.
import type { ModelSelection, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export interface MachinePolicyGate {
  /** Why this turn may not start; null when it may. */
  readonly turn: (turn: {
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<string | null>;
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

export const machinePolicyLayoutRefusal: MachinePolicyGate["layoutCommands"] = (projectId) =>
  Effect.suspend(() => gate?.layoutCommands(projectId) ?? Effect.succeed(null));

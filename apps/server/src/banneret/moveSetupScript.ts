// Banneret Hub: the setup script of the worktree a person's Move to… made, run and shown the way a
// new worktree thread's is (docs/hub/map/orchestrators.md, "Moving a thread"). Only the app's move
// asks for this: an agent's move and a thread arriving from another machine never do.
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { WorktreeSetupTracker } from "../project/WorktreeSetupTracker.ts";
import { projectCommandsForLink } from "../workspace/TaskFolders.ts";

export interface MovedWorktree {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly path: string;
  readonly branch: string;
}

const run = Effect.fn("BanneretThreadMove.runSetupScript")(function* (
  made: MovedWorktree,
  runner: ProjectSetupScriptRunner["Service"],
  tracker: WorktreeSetupTracker["Service"],
) {
  const { threadId, projectId, path: worktreePath } = made;
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  if (!thread || projectCommandsForLink(thread.linkOrigin) !== "permitted") return;
  const project = Option.getOrUndefined(yield* (yield* ProjectService).getById(projectId));
  if (!project) return;
  const result = yield* runner
    .runForThread({
      threadId,
      projectId,
      projectCwd: project.workspaceRoot,
      worktreePath,
      project: { id: project.id, workspaceRoot: project.workspaceRoot, scripts: project.scripts },
      observeCompletion: {
        onOutputLine: (line) => tracker.appendTail(threadId, "setup-script", line),
      },
    })
    .pipe(Effect.result);
  // A project without a setup script shows nothing.
  if (result._tag === "Success" && result.success.status !== "started") return;
  yield* tracker.begin({
    threadId,
    branch: made.branch,
    baseRef: null,
    stages: ["setup-script", "agent"],
    fiber: yield* Effect.fiber,
  });
  // The thread has its agent already. "agent" done is what lets the person send a message.
  const releaseAgent = tracker.stageStatus(threadId, "agent", "done");
  yield* Effect.gen(function* () {
    if (result._tag === "Failure") {
      yield* tracker.stageStatus(threadId, "setup-script", "failed", result.failure.message);
    } else if (result.success.status === "started") {
      const setup = result.success;
      yield* tracker.update(threadId, (snapshot) => ({
        ...snapshot,
        worktreePath,
        setupScript: {
          name: setup.scriptName,
          command: setup.scriptCommand,
          terminalId: setup.terminalId,
        },
      }));
      yield* tracker.stageStatus(threadId, "setup-script", "running");
      // As on a new thread, only a script that does not run alongside the agent holds it back.
      if (setup.async) yield* releaseAgent;
      const completion = setup.completion ? yield* setup.completion : undefined;
      if (completion?.skipped) yield* tracker.stageStatus(threadId, "setup-script", "skipped");
      else
        yield* tracker.stageStatus(
          threadId,
          "setup-script",
          completion === undefined || completion.exitCode === 0 ? "done" : "failed",
          completion ? `exited with ${completion.exitCode ?? "no exit code"}` : null,
        );
    }
    yield* releaseAgent;
    // The worktree is ready whatever the script did: a failed stage says the script failed.
    yield* tracker.finish(threadId, "done");
  }).pipe(Effect.onInterrupt(() => tracker.finish(threadId, "cancelled")));
});

/** Starts the script and returns at once. A server that cannot run setup scripts runs none. */
export const startMoveSetupScript = Effect.fnUntraced(function* (made: MovedWorktree) {
  const runner = yield* Effect.serviceOption(ProjectSetupScriptRunner);
  const tracker = yield* Effect.serviceOption(WorktreeSetupTracker);
  if (Option.isNone(runner) || Option.isNone(tracker)) return;
  yield* run(made, runner.value, tracker.value).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("A moved thread's setup script did not run", {
        threadId: made.threadId,
        cause,
      }),
    ),
    Effect.forkDetach,
  );
});

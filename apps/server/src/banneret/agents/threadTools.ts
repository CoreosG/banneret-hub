// Banneret Hub: the agent tools for moving a thread and for orchestrator roles. They call the
// same service methods the thread menu does (ThreadMove.ts, Orchestrator.ts), for any workspace,
// Personal included. A thread's own tool access level decides whether it may use them.
import {
  OrchestratorDesignations,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  ThreadMovePlan,
  ThreadMoveResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";

const failure = OrchestratorMcpFailure;
const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

/**
 * The held call the approval machine runs now. `runAtTurnEnd` lets the tool finish the call when the
 * calling turn ends instead; it is absent once that turn has ended.
 */
export const ApprovedCall = Context.Reference<
  | { readonly runAtTurnEnd?: (note: string) => Effect.Effect<void, OrchestratorMcpFailure> }
  | undefined
>("banneret/ApprovedCall", { defaultValue: () => undefined });

export const movesAtTurnEnd = "Will move when this turn ends.";
const ThreadMoveLater = Schema.Struct({
  threadId: ThreadId,
  status: Schema.Literal(movesAtTurnEnd),
});

export const ThreadMoveTool = Tool.make("banneret_thread_move", {
  description:
    "Move a thread to another project, or copy it there. The target must be a project of your own workspace, or No project. `plan` says which, and which orchestrator roles a move ends. `move` keeps the thread and its history. A thread with a worktree or files of its own is copied, not moved: `copy` starts a new thread from its conversation and leaves the original. `projectId` null is No project. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    action: Schema.Literals(["plan", "move", "copy"]),
    projectId: Schema.NullOr(ProjectId),
    threadId: Schema.optional(ThreadId),
  }),
  // The waiting result comes first: encoding as the plain result would drop its status.
  success: Schema.Union([ThreadMoveLater, ThreadMovePlan, ThreadMoveResult]),
  failure,
  failureMode: "return",
  dependencies,
});

export const OrchestratorTool = Tool.make("banneret_orchestrator", {
  description:
    "Read or change who is your person's orchestrator, in your own workspace only (the one your thread's project belongs to; a No project thread: the one it is main of, else Personal). `workspace` may name it by id (`personal` or the company workspace's id); leave it out. `get` lists the main orchestrator and project orchestrators for local threads. In a linked or shared thread it reports only whether this thread holds either role and who is designated for this thread’s project. `set` designates `threadId` (this thread if omitted) as main, or as the orchestrator of `projectId`. `clear` takes the role away from `threadId` (this thread if omitted). `create` starts your person's main orchestrator thread when there is none, and is refused when there is one. Use `create` and `set` of the main orchestrator only when your person asks, because the Hub never sets up an orchestrator on its own. `get` shows their answer as `choice`: when it is declined, `create` and `set` of the main orchestrator are refused, and they can set one up from the Set up orchestrator row. You cannot record their answer for them. When the slot already holds another thread, `replace` must be keep: that thread stays active, and only your person settles it. A thread outside the workspace is moved into No project first, only with `moveIn` true.",
  parameters: Schema.Struct({
    action: Schema.Literals(["get", "set", "clear", "create"]),
    workspace: Schema.optional(Schema.NonEmptyString),
    projectId: Schema.optional(ProjectId),
    threadId: Schema.optional(ThreadId),
    replace: Schema.optional(Schema.Literal("keep")),
    moveIn: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Union([
    OrchestratorDesignations,
    Schema.Struct({
      isMainOrchestrator: Schema.Boolean,
      isProjectOrchestrator: Schema.Boolean,
      projectOrchestratorThreadId: Schema.NullOr(ThreadId),
    }),
  ]),
  failure,
  failureMode: "return",
  dependencies,
});

export const isOrchestratorRead = (name: string, args: unknown) =>
  name === OrchestratorTool.name &&
  typeof args === "object" &&
  args !== null &&
  "action" in args &&
  args.action === "get";

// The actions that only read, for Banneret tools that also write. banneret_pause has none.
const readActions: Record<string, readonly unknown[]> = {
  [ThreadMoveTool.name]: ["plan"],
  [OrchestratorTool.name]: ["get"],
};
export const isReadAction = (name: string, args: unknown) =>
  typeof args === "object" &&
  args !== null &&
  "action" in args &&
  !!readActions[name]?.includes(args.action);

export const orchestratorReadTimeout = "3 seconds";
export const orchestratorReadTimeoutMessage = "Could not read the orchestrator in time.";

export const orchestratorReadAccess = Context.Reference<
  Effect.Effect<boolean, McpSchema.InvalidParams>
>("banneret/OrchestratorReadAccess", { defaultValue: () => Effect.succeed(false) });

export const threadToolNames: ReadonlyArray<string> = [ThreadMoveTool.name, OrchestratorTool.name];

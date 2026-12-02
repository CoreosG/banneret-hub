import {
  OrchestratorMcpFailure,
  type OrchestratorSelection,
  type ThreadId,
  type ThreadMoveInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { selection } from "../Orchestrator.ts";
import { loadScopes } from "../OrchestratorScope.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMove from "../ThreadMove.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const isFailure = Schema.is(OrchestratorMcpFailure);
export const reason = (error: unknown) =>
  isFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error instanceof Error ? error.message : String(error),
      });

/** A linked or shared thread acts for someone else's session, not for this machine's person. */
const assertOwnCaller = Effect.fn("BanneretAgents.assertOwnCaller")(function* (caller: ThreadId) {
  const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(caller, []);
  if (thread.linkOrigin || thread.guestShare)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "A linked or shared thread cannot move threads or set orchestrators.",
    });
});

export const moveHandler = Effect.fn("BanneretAgents.moveHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "plan" | "move" | "copy";
    readonly projectId: ThreadMoveInput["projectId"];
    readonly threadId?: ThreadId | undefined;
  },
) {
  yield* assertOwnCaller(caller);
  const move = { threadId: input.threadId ?? caller, projectId: input.projectId };
  if (input.action === "plan") return yield* ThreadMove.plan(move);
  if (input.action === "move") return yield* ThreadMove.move(move);
  return yield* ThreadMove.copy(move);
});

type Set = Extract<OrchestratorSelection, { action: "set" }>;

export const orchestratorHandler = Effect.fn("BanneretAgents.orchestratorHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "get" | "set" | "clear";
    readonly workspace: string;
    readonly projectId?: Set["projectId"];
    readonly threadId?: ThreadId | undefined;
    readonly replace?: "keep" | undefined;
    readonly moveIn?: boolean | undefined;
  },
) {
  yield* assertOwnCaller(caller);
  const wanted = input.workspace.trim().toLowerCase();
  const scope = (yield* loadScopes()).find((candidate) => candidate.name.toLowerCase() === wanted);
  if (!scope) return yield* invalid(`There is no workspace named ${input.workspace}.`);
  const base = scope.relayOrigin === undefined ? {} : { relayOrigin: scope.relayOrigin };
  const target = input.threadId ?? caller;
  const slot = input.projectId ? { projectId: input.projectId } : {};
  if (input.action === "get") return yield* selection({ ...base, action: "get" });
  if (input.action === "clear") {
    const current = yield* selection({ ...base, action: "get" });
    const holder = input.projectId ? current.projects[input.projectId] : current.main;
    if (holder !== target) return current;
    return yield* selection({ ...base, ...slot, action: "set", threadId: null });
  }
  return yield* selection({
    ...base,
    ...slot,
    action: "set",
    threadId: target,
    ...(input.replace ? { replace: input.replace } : {}),
    ...(input.moveIn ? { moveIn: true } : {}),
  });
});

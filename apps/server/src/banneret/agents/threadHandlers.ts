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

export const moveHandler = (
  caller: ThreadId,
  input: {
    readonly action: "plan" | "move" | "copy";
    readonly projectId: ThreadMoveInput["projectId"];
    readonly threadId?: ThreadId | undefined;
  },
) => {
  const move = { threadId: input.threadId ?? caller, projectId: input.projectId };
  return Effect.gen(function* () {
    if (input.action === "plan") return yield* ThreadMove.plan(move);
    if (input.action === "move") return yield* ThreadMove.move(move);
    return yield* ThreadMove.copy(move);
  }).pipe(Effect.mapError(reason));
};

type Set = Extract<OrchestratorSelection, { action: "set" }>;

export const orchestratorHandler = Effect.fn("BanneretAgents.orchestratorHandler")(function* (
  caller: ThreadId,
  input: {
    readonly action: "get" | "set";
    readonly workspace: string;
    readonly projectId?: Set["projectId"];
    readonly threadId?: Set["threadId"] | undefined;
    readonly replace?: Set["replace"];
    readonly moveIn?: boolean | undefined;
  },
) {
  const wanted = input.workspace.trim().toLowerCase();
  const scope = (yield* loadScopes()).find((candidate) => candidate.name.toLowerCase() === wanted);
  if (!scope) return yield* invalid(`There is no workspace named ${input.workspace}.`);
  const base = scope.relayOrigin === undefined ? {} : { relayOrigin: scope.relayOrigin };
  if (input.action === "get") return yield* selection({ ...base, action: "get" });
  return yield* selection({
    ...base,
    action: "set",
    threadId: input.threadId === undefined ? caller : input.threadId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.replace ? { replace: input.replace } : {}),
    ...(input.moveIn ? { moveIn: true } : {}),
  });
}, Effect.mapError(reason));

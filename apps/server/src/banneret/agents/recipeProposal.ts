import { OrchestratorMcpFailure, RecipeSetupProposal, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { makeRecipeSetups } from "../chat/RecipeSetup.ts";
import { makeThreadRelayResolvers } from "./AgentRelays.ts";
import { assertOwnCaller } from "./threadHandlers.ts";

export const RecipeProposalTool = Tool.make("banneret_recipe_propose", {
  description:
    "Fill the unsaved recipe form for this setup chat. Ask the owner about the recipe first. Only the owner can save and subscribe it.",
  parameters: RecipeSetupProposal,
  success: Schema.Void,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

export const recipeProposalHandler = Effect.fn("BanneretAgents.recipeProposal")(function* (
  caller: ThreadId,
  proposal: RecipeSetupProposal,
) {
  yield* assertOwnCaller(caller);
  const setups = yield* makeRecipeSetups;
  const setup = yield* setups.read(caller);
  const threads = yield* ThreadManagementService;
  const thread = setup && (yield* threads.getThreadShell(caller));
  const resolve = yield* makeThreadRelayResolvers;
  if (
    !setup ||
    !thread ||
    thread.archivedAt ||
    thread.deletedAt ||
    thread.projectId !== setup.projectId ||
    (yield* resolve.workspaceRelay(caller)) !== setup.relayOrigin ||
    !(yield* setups.propose(caller, proposal))
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only this recipe's private setup chat can fill its unsaved form.",
    });
  }
});

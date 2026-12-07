// Banneret Hub: recipes for the agent lane, read and saved on this machine through its server. A recipe's
// project, instructions and output rules never come from the relay. Only a person's session may call these.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RECIPE_WS_METHODS,
  type BanneretRecipe,
  type BanneretRecipeRun,
  type BanneretRecipeSaveInput,
  type RecipeRunCard,
  type RecipeSetupStart,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { RelayTarget } from "../enrolmentStore";

const RECIPES_FLAG = "recipes";
/** Recipes need the agent lane too. */
export const recipesOffered = (flags: readonly string[]) =>
  flags.includes(RECIPES_FLAG) && flags.includes("agent_lane");

const listCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipes",
  tag: BANNERET_RECIPE_WS_METHODS.list,
});
const saveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-save",
  tag: BANNERET_RECIPE_WS_METHODS.save,
});
const removeCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-delete",
  tag: BANNERET_RECIPE_WS_METHODS.remove,
});
const runsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-runs",
  tag: BANNERET_RECIPE_WS_METHODS.runs,
});
const decideCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-kept",
  tag: BANNERET_RECIPE_WS_METHODS.decide,
});

const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message ? error.message : fallback;
};

export async function recipes({
  environmentId,
  relayOrigin,
}: RelayTarget): Promise<readonly BanneretRecipe[]> {
  const reply = await runAtomCommand(appAtomRegistry, listCommand, {
    environmentId,
    input: { relayOrigin },
  });
  if (reply._tag !== "Success")
    throw new Error(failure(reply.cause, "Could not read the recipes."));
  return reply.value;
}

export async function saveRecipe(
  { environmentId, relayOrigin }: RelayTarget,
  recipe: Omit<BanneretRecipeSaveInput, "relayOrigin">,
): Promise<BanneretRecipe> {
  const reply = await runAtomCommand(appAtomRegistry, saveCommand, {
    environmentId,
    input: { relayOrigin, ...recipe },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not save the recipe."));
  return reply.value;
}

export async function deleteRecipe({ environmentId, relayOrigin }: RelayTarget, id: string) {
  const reply = await runAtomCommand(appAtomRegistry, removeCommand, {
    environmentId,
    input: { relayOrigin, id },
  });
  if (reply._tag !== "Success")
    throw new Error(failure(reply.cause, "Could not delete the recipe."));
}

export async function recipeRuns(
  { environmentId, relayOrigin }: RelayTarget,
  filter?: { recipeId: string } | { pendingOnly: true },
): Promise<readonly BanneretRecipeRun[]> {
  const reply = await runAtomCommand(appAtomRegistry, runsCommand, {
    environmentId,
    input: { relayOrigin, ...filter },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not read the runs."));
  return reply.value;
}

export async function recipeRunForCard(
  { environmentId, relayOrigin }: RelayTarget,
  card: RecipeRunCard,
) {
  const reply = await runAtomCommand(appAtomRegistry, runsCommand, {
    environmentId,
    input: { relayOrigin, card },
  });
  return reply._tag === "Success" ? reply.value[0] : undefined;
}

/** The owner decides: post or discard a kept result, or Run or Skip a run that waits for the OK. */
export async function decideKept(
  { environmentId, relayOrigin }: RelayTarget,
  deliveryId: string,
  decision: "post" | "discard" | "run" | "skip",
  editedText?: string,
) {
  const reply = await runAtomCommand(appAtomRegistry, decideCommand, {
    environmentId,
    input: { relayOrigin, deliveryId, decision, ...(editedText !== undefined && { editedText }) },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not do that."));
}

const startSetupCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-setup-start",
  tag: BANNERET_RECIPE_WS_METHODS.startSetup,
});
const readSetupCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:recipe-setup-read",
  tag: BANNERET_RECIPE_WS_METHODS.readSetup,
});

export function useRecipeSavePermission(environmentId: RelayTarget["environmentId"]) {
  return useAtomValue(saveCommand.permissionAtom(environmentId));
}

export async function startRecipeSetup(
  { environmentId, relayOrigin }: RelayTarget,
  input: Omit<typeof RecipeSetupStart.Type, "relayOrigin">,
) {
  const reply = await runAtomCommand(appAtomRegistry, startSetupCommand, {
    environmentId,
    input: { relayOrigin, ...input },
  });
  if (reply._tag !== "Success")
    throw new Error(failure(reply.cause, "Could not open the setup chat."));
}

export async function readRecipeSetup(
  environmentId: RelayTarget["environmentId"],
  threadId: ThreadId,
) {
  const reply = await runAtomCommand(appAtomRegistry, readSetupCommand, {
    environmentId,
    input: { threadId },
  });
  if (reply._tag !== "Success")
    throw new Error(failure(reply.cause, "Could not read the setup chat."));
  return reply.value;
}

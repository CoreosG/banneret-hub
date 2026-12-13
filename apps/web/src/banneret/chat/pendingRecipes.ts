import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { BanneretRecipeRun, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { relayKey, type RelayTarget } from "../enrolmentStore";
import { recipeRuns } from "./recipes";

interface PendingRead {
  readonly value?: readonly BanneretRecipeRun[];
  readonly error?: string;
}

// All open views share one read and one refresh timer per company on each machine.
// A different target never renders the previous target's reply while it loads.
const pending = Atom.family((key: string | null) => {
  const read = async (): Promise<PendingRead> => {
    if (key === null) return { value: [] };
    const [environmentId, relayOrigin] = key.split("\u0000") as [EnvironmentId, string];
    try {
      const runs = await recipeRuns({ environmentId, relayOrigin }, { pendingOnly: true });
      return { value: runs.filter((run) => run.state === "kept" || run.state === "awaiting_ok") };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : "Could not read pending recipes." };
    }
  };
  const atom = Atom.make(Effect.promise(read)).pipe(Atom.setIdleTTL(0));
  return key === null ? atom : atom.pipe(Atom.withRefresh("10 seconds"), Atom.setIdleTTL(0));
});

export function usePendingRecipes(target: RelayTarget | null) {
  const atom = pending(target ? relayKey(target) : null);
  const reply = Option.getOrUndefined(AsyncResult.value(useAtomValue(atom)));
  const refresh = useAtomRefresh(atom);
  return { ...reply, refresh };
}

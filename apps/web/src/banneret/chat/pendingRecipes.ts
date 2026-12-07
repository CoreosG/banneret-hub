import { useEffect, useState } from "react";

import type { RelayTarget } from "../enrolmentStore";
import { useChatRead } from "./client";
import { recipeRuns } from "./recipes";

export function usePendingRecipes(target: RelayTarget | null) {
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const enabled = target !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recipe runs can change without a relay event
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setRevision((value) => value + 1), 10_000);
    return () => clearInterval(timer);
  }, [enabled]);
  const read = useChatRead(
    () => (target ? recipeRuns(target, { pendingOnly: true }) : Promise.resolve([])),
    JSON.stringify([target?.environmentId, target?.relayOrigin, revision]),
  );
  return { ...read, refresh };
}

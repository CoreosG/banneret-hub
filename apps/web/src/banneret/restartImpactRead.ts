// Banneret Hub: reads each restarting machine's counts from that machine's own server, over the
// connection the app already holds, each time a confirmation opens.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { BANNERET_RESTART_IMPACT_WS_METHOD, type BanneretRestartImpact } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { RestartReadings, RestartTarget } from "./restartImpact.logic";

const READ_TIMEOUT_MS = 3_000;

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:restart-impact",
  tag: BANNERET_RESTART_IMPACT_WS_METHOD,
});

const askMachine = async ({ environmentId, restart }: RestartTarget) => {
  const reply = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input: { restart, linked: false } },
    // An older server has no such method: the dialog says so on the machine's own line.
    { reportFailure: false, reportDefect: false },
  );
  return reply._tag === "Success" ? reply.value.here : null;
};

/** The machine's counts, or null when it is not connected, does not answer in time or cannot count. */
export async function readRestartImpact(
  target: RestartTarget,
  ask: (target: RestartTarget) => Promise<BanneretRestartImpact | null> = askMachine,
): Promise<BanneretRestartImpact | null> {
  if (!target.connected) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ask(target),
      new Promise<null>((resolve) => {
        timer = setTimeout(resolve, READ_TIMEOUT_MS, null);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Atoms nobody reads are dropped, so each opening of a confirmation counts again.
const readingAtom = Atom.family((key: string) => {
  const target = JSON.parse(key) as RestartTarget;
  return Atom.make(Effect.promise(() => readRestartImpact(target))).pipe(
    Atom.withLabel(`banneret:restart-impact:${key}`),
  );
});

const readingsAtom = Atom.family((targets: string) =>
  Atom.make(
    (get): RestartReadings =>
      new Map(
        (JSON.parse(targets) as ReadonlyArray<RestartTarget>).map((target) => {
          const result = get(readingAtom(JSON.stringify(target)));
          return [target.environmentId, AsyncResult.isSuccess(result) ? result.value : "checking"];
        }),
      ),
  ),
);

/** The counts for an open confirmation. */
export function useRestartImpact(
  targets: ReadonlyArray<RestartTarget>,
  open: boolean,
): RestartReadings {
  return useAtomValue(readingsAtom(JSON.stringify(open ? targets : [])));
}

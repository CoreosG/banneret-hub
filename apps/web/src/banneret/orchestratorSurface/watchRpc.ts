// Banneret Hub: an orchestrator's mode over the machine's own RPC. A failure keeps the server's `code`, so
// the panel can say "only a person" apart from any other trouble. `WatchClient` is the seam tests replace.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATOR_WATCH_METHOD,
  type EnvironmentId,
  type OrchestratorWatchSettings,
  type OrchestratorWatchStatus,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export interface WatchTarget {
  readonly environmentId: string;
  /** The workspace key the orchestrator's designations sit under: `personal` or a company workspace's id. */
  readonly scope: string;
  readonly threadId: string;
}
export interface WatchClient {
  readonly read: (target: WatchTarget) => Promise<OrchestratorWatchStatus>;
  readonly save: (
    target: WatchTarget,
    settings: OrchestratorWatchSettings,
  ) => Promise<OrchestratorWatchStatus>;
}

export const watchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:orchestrator-watch",
  tag: ORCHESTRATOR_WATCH_METHOD,
});

async function call(
  target: WatchTarget,
  settings: OrchestratorWatchSettings | undefined,
): Promise<OrchestratorWatchStatus> {
  const result = await runAtomCommand(appAtomRegistry, watchCommand, {
    environmentId: target.environmentId as EnvironmentId,
    input: {
      scope: target.scope,
      threadId: target.threadId as never,
      ...(settings ? { settings } : {}),
    },
  });
  if (result._tag === "Success") return result.value;
  throw Cause.squash(result.cause);
}

export const rpcWatchClient: WatchClient = {
  read: (target) => call(target, undefined),
  save: (target, settings) => call(target, settings),
};

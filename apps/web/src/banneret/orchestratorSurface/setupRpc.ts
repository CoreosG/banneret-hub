// Banneret Hub: the Setup tab's Machines, Access and Rules over the machine's own RPC. A failure keeps the
// server's `code`, so "only a person" reads apart from any other trouble. `SetupClient` is the seam tests replace.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATOR_SETUP_METHOD,
  type EnvironmentId,
  type SetupAccessRef,
  type SetupTab,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export interface SetupTarget {
  readonly environmentId: string;
  /** The workspace key the orchestrator's designations sit under: `personal` or a company workspace's id. */
  readonly scope: string;
  readonly threadId: string;
}
export interface SetupClient {
  readonly read: (target: SetupTarget) => Promise<SetupTab>;
  /** Removes one access entry the tab lists and answers with the tab as it then stands. */
  readonly remove: (target: SetupTarget, access: SetupAccessRef) => Promise<SetupTab>;
}

export const setupCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:orchestrator-setup",
  tag: ORCHESTRATOR_SETUP_METHOD,
});

async function call(
  target: SetupTarget,
  request: { readonly kind: "read" } | { readonly kind: "removeAccess"; access: SetupAccessRef },
): Promise<SetupTab> {
  const base = { scope: target.scope, threadId: target.threadId as never };
  const result = await runAtomCommand(appAtomRegistry, setupCommand, {
    environmentId: target.environmentId as EnvironmentId,
    input: request.kind === "read" ? { kind: "read", ...base } : { ...request, ...base },
  });
  if (result._tag === "Success") return result.value;
  throw Cause.squash(result.cause);
}

export const rpcSetupClient: SetupClient = {
  read: (target) => call(target, { kind: "read" }),
  remove: (target, access) => call(target, { kind: "removeAccess", access }),
};

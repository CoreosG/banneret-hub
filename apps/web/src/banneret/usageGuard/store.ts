// Banneret Hub: the usage guard's status feed and commands. Every change is verified on the server as
// a person's; the UI only hides what a session cannot do.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  UsageGuardSetInput,
  UsageGuardStatus,
  UsageGuardWorkspaceSettings,
  UsageSwitchActionInput,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { switchProblem } from "./logic";

const watch = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "banneret:usageGuard:watch",
  tag: "server.banneretUsageGuardWatch",
});
const setAccount = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:usageGuard:set",
  tag: "server.banneretUsageGuardSet",
});
const setWorkspace = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:usageGuard:workspace",
  tag: "server.banneretUsageGuardWorkspaceSet",
});
const act = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:usageGuard:switch",
  tag: "server.banneretUsageGuardSwitch",
});
const resume = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:usageGuard:resume",
  tag: "server.banneretUsageGuardResume",
});

const idle = Atom.make(null);

export function useUsageGuard(environmentId: EnvironmentId | null | undefined) {
  const result = useAtomValue(environmentId ? watch({ environmentId, input: {} }) : idle);
  return result?._tag === "Success" ? (result.value as UsageGuardStatus) : undefined;
}

/**
 * Whether this is a verified person's session: the server says so in the feed. Anyone else reads
 * values and sees no controls, and the server refuses a change from them regardless.
 */
export function useCanChangeUsageGuard(environmentId: EnvironmentId | null | undefined) {
  return useUsageGuard(environmentId)?.person === true;
}

export type GuardOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string };

const outcome = (reply: { readonly _tag: string; readonly cause?: Cause.Cause<unknown> }) => {
  if (reply._tag === "Success") return { ok: true } as const;
  const error = reply.cause ? Cause.squash(reply.cause) : undefined;
  const fields = error as { code?: string; message?: string } | undefined;
  return { ok: false, message: switchProblem(fields?.code, fields?.message) } as const;
};

export async function saveAccount(environmentId: EnvironmentId, input: UsageGuardSetInput) {
  return outcome(await runAtomCommand(appAtomRegistry, setAccount, { environmentId, input }));
}
export async function saveWorkspace(
  environmentId: EnvironmentId,
  input: UsageGuardWorkspaceSettings,
) {
  return outcome(await runAtomCommand(appAtomRegistry, setWorkspace, { environmentId, input }));
}
export async function switchAction(environmentId: EnvironmentId, input: UsageSwitchActionInput) {
  return outcome(await runAtomCommand(appAtomRegistry, act, { environmentId, input }));
}
export async function resumeAccount(
  environmentId: EnvironmentId,
  input: { accountKey: string; workspaceId: string },
) {
  return outcome(await runAtomCommand(appAtomRegistry, resume, { environmentId, input }));
}

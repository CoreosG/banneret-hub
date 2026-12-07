import * as Context from "effect/Context";
import { OUTSIDE_WRITE_TOOL } from "./sandbox/OutsideThread.ts";

const actionOf = (args: unknown) =>
  typeof args === "object" && args !== null && "action" in args ? args.action : undefined;
const hasField = (args: unknown, key: string) =>
  typeof args === "object" && args !== null && key in args
    ? (args as Record<string, unknown>)[key]
    : undefined;

export const remoteEnvironment = (args: unknown, here: string) => {
  const environment =
    hasField(args, "environmentId") ?? hasField(hasField(args, "target"), "environmentId");
  return typeof environment === "string" && environment !== here ? environment : undefined;
};

const orchestratorChanges: ReadonlySet<unknown> = new Set(["set", "clear", "create"]);
const providerChanges = new Set([
  "provider.auth.start",
  "provider.auth.respond",
  "provider.auth.complete",
  "provider.auth.logout",
  "provider.auth.removeMethod",
  "provider.auth.cancel",
  "provider.auth.importProfile",
  "provider.auth.reconnectProfile",
]);
const personSettings = new Set(["server.banneretSettingsSet", "server.banneretPersonDevices"]);
const crossWorkspaceChanges = new Set([
  "cross-workspace.grant",
  "cross-workspace.revoke",
  "server.banneretPeerGrantAct",
]);
const outgoingPosts = new Set([
  "banneret_chat_post",
  "banneret_chat_reply",
  "banneret_chat_progress",
  "banneret_chat_ask",
  "recipe.post",
  "banneret_agent_ask",
  "banneret_agent_answer",
  "banneret_handoff_offer",
]);

/** The boundary between repeatable approvals and a person's approval of one exact call. */
export const sensitiveAction = (input: {
  readonly name: string;
  readonly args: unknown;
  readonly remote?: boolean;
  readonly roleChange?: boolean;
}): boolean => {
  const { name, args } = input;
  const action = actionOf(args);
  return (
    input.remote === true ||
    input.roleChange === true ||
    (name === "banneret_orchestrator" && orchestratorChanges.has(action)) ||
    name === "orchestrator.reconcile" ||
    name === "orchestrator.handoff" ||
    crossWorkspaceChanges.has(name) ||
    providerChanges.has(name) ||
    personSettings.has(name) ||
    outgoingPosts.has(name) ||
    (name === "banneret_recipe_approval" && action === "post") ||
    name === OUTSIDE_WRITE_TOOL ||
    (name === "banneret_usage_switch" && action !== "preview")
  );
};

export const SensitiveCallApproval = Context.Reference<
  | {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
    }
  | undefined
>("banneret/SensitiveCallApproval", { defaultValue: () => undefined });

export const sensitiveApprovalRequired = "A confirmed device must approve this exact action.";

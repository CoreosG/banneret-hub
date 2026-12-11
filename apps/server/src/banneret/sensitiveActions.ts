// @effect-diagnostics nodeBuiltinImport:off - Bind approvals to canonical, server-decoded arguments.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import {
  PEER_LINK_THREAD_STREAM_ROUTE,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { mcpRead, mcpSafe, mcpSensitive, wsSafe, wsSensitive } from "./dispatchCatalog.ts";
import {
  deviceHubDispatch,
  httpPerson,
  httpRead,
  httpSafe,
  linkedAgentActivityPath,
  linkedRestartImpactPath,
  linkedPersonaRunPath,
  ownerConfirmationsPath,
  peerPairingApprovalPath,
  peerPairingDispatch,
} from "./httpDispatchCatalog.ts";

export type DispatchSurface =
  | "ws"
  | "http"
  | "mcp"
  | "plugin"
  | "peer"
  | "workflow"
  | "local"
  | "upstream";
type DispatchKind =
  | "read"
  | "safe"
  | "sensitive"
  | "media-person"
  | "attested"
  | "request"
  | "proof"
  | "runtime-question";
type Classification = DispatchKind | ((args: unknown) => DispatchKind);
const field = (args: unknown, key: string): unknown =>
  typeof args === "object" && args !== null && Object.hasOwn(args, key)
    ? (args as Record<string, unknown>)[key]
    : undefined;

export const runtimeQuestionTarget = (args: unknown) => {
  const threadId = field(args, "threadId");
  const requestId = field(args, "requestId");
  const answers = field(args, "answers");
  return field(args, "type") === "runtime-request.respond" &&
    typeof threadId === "string" &&
    typeof requestId === "string" &&
    typeof answers === "object" &&
    answers !== null &&
    field(args, "decision") === undefined &&
    field(args, "feedback") === undefined
    ? { threadId: ThreadId.make(threadId), requestId: RuntimeRequestId.make(requestId) }
    : undefined;
};

export const remoteEnvironment = (args: unknown, here: string) => {
  const environment = field(args, "environmentId") ?? field(field(args, "target"), "environmentId");
  return typeof environment === "string" && environment !== here ? environment : undefined;
};

const from = (classification: Classification, names: readonly string[]) =>
  names.map((name): [string, Classification] => [name, classification]);
const chatReads = new Set([
  "handoffs",
  "directory",
  "requests",
  "handles",
  "ownerAsks",
  "officeAsks",
  "reviewAsks",
  "dmSettings",
  "deletion",
  "search",
  "around",
  "list",
  "messages",
  "thread",
  "members",
  "replyPreview",
  "subscribeLane",
  "read",
]);
const threadCommands = new Set([
  "message.dispatch",
  "thread.archive",
  "thread.unarchive",
  "thread.visit",
  "thread.mark-unread",
  "thread.model-selection.set",
  "thread.user-input.dismiss",
  "thread.stop",
  "run.interrupt",
  "queued-run.cancel",
  "queued-run.edit",
  "queued-run.start",
  "prepared-run.retry",
]);
const safeMcpActions = (choices: readonly string[]) => {
  const safe = new Set(choices);
  return (args: unknown): DispatchKind =>
    safe.has(String(field(args, "action"))) ? "safe" : "sensitive";
};
const projectUpdate = (args: unknown): DispatchKind =>
  ["workspaceRoot", "repository", "repositoryUrl", "scripts", "workspace"].some(
    (key) => field(args, key) !== undefined,
  )
    ? "sensitive"
    : "safe";
const projectCreate = (args: unknown): DispatchKind => {
  const scripts = field(args, "scripts");
  return Array.isArray(scripts) && scripts.length > 0 ? "sensitive" : "safe";
};
const projectMutation = (args: unknown): DispatchKind => {
  const type = field(args, "type");
  if (type === "project.create") return projectCreate(args);
  return type === "project.update" ? projectUpdate(args) : "sensitive";
};

const registry: Record<DispatchSurface, ReadonlyMap<string, Classification>> = {
  http: new Map([
    ...from("read", httpRead),
    ...from("safe", httpSafe),
    ...from("sensitive", httpPerson),
    ...from("request", [`POST ${peerPairingApprovalPath}`]),
    [deviceHubDispatch, "media-person"],
    ["POST /api/projects/mutate", projectMutation],
    [
      "POST /oauth/mcp/decision",
      (args) =>
        ["pairing-code", "deny"].includes(String(field(field(args, "decision"), "_tag")))
          ? "safe"
          : "sensitive",
    ],
    [peerPairingDispatch, "proof"],
  ]),
  ws: new Map([
    ...from("safe", wsSafe),
    ...from("sensitive", wsSensitive),
    [
      "banneretRelay.chat",
      (args) => {
        const action = field(args, "action");
        const kind = field(action, "kind");
        return chatReads.has(String(kind)) ||
          (kind === "threadChat" && field(action, "settings") === undefined)
          ? "safe"
          : "sensitive";
      },
    ],
    [
      "server.banneretTeamPerson",
      // A wake posts a message and spends the owner's usage: classified like a chat post.
      (args) => (field(field(args, "action"), "kind") === "read" ? "safe" : "sensitive"),
    ],
    [
      "orchestration.dispatchCommand",
      (args) =>
        threadCommands.has(String(field(args, "type")))
          ? "safe"
          : runtimeQuestionTarget(args)
            ? "runtime-question"
            : "sensitive",
    ],
    ["projects.mutate", projectMutation],
  ]),
  mcp: new Map([
    ...from("read", mcpRead),
    ...from("safe", mcpSafe),
    ...from("sensitive", mcpSensitive),
    // This tool only creates a local card. The link needs the person's answer over WS.
    ...from("request", ["t3_environment_link", "banneret_peer_prepare_write"]),
    [
      "banneret_orchestrator",
      safeMcpActions(["read", "get", "list", "status", "options", "resolve"]),
    ],
    ["banneret_recipe_approval", safeMcpActions(["list", "edit", "pass", "discard"])],
    ["banneret_thread_move", safeMcpActions(["plan", "move"])],
    ["banneret_usage_switch", safeMcpActions(["preview"])],
    ["t3_project_create", projectCreate],
    ["t3_project_update", projectUpdate],
    ["t3_thread_transfer", safeMcpActions(["fork", "merge_back", "options", "status"])],
    [
      "t3_workflow",
      safeMcpActions([
        "list",
        "read",
        "questions",
        "store",
        "hooks",
        "start",
        "resume",
        "cancel",
        "withdraw",
        "store_set",
        "store_delete",
      ]),
    ],
  ]),
  plugin: new Map(
    from("sensitive", ["* /banneret/plugins/:source", "GET /banneret/sources/oauth/callback"]),
  ),
  upstream: new Map(),
  peer: new Map([
    ...from("request", [`POST ${peerPairingApprovalPath}`]),
    // Its receiver verifies a signed operation and the source person's approval itself.
    ...from("attested", ["t3_linked_organization", `POST ${ownerConfirmationsPath}`]),
    ...from("read", [
      `GET ${linkedAgentActivityPath}`,
      `GET ${linkedRestartImpactPath}`,
      `GET ${linkedPersonaRunPath}/state`,
      `GET ${PEER_LINK_THREAD_STREAM_ROUTE}`,
      `GET ${PEER_LINK_THREAD_HISTORY_ROUTE}`,
      `GET ${PEER_LINK_THREAD_ITEM_ROUTE}`,
      "ci_logs",
      "list_thread_pull_requests",
      "pull_request_list",
      "pull_request_read",
      "read_pull_request_guide",
      "t3_thread_list",
      "t3_thread_show",
      "t3_thread_read",
      "t3_thread_wait",
      "t3_project_list",
      "t3_project_read",
      "t3_environment_read",
      "t3_mcp_servers_read",
      "t3_thread_search",
      "t3_worktree_list",
      "t3_worktree_status",
      "orchestrator_capabilities",
      "task_status",
    ]),
    ...from("safe", [
      // Like a launch over a link; the route itself refuses a read-only one.
      `POST ${linkedPersonaRunPath}/start`,
      `POST ${linkedPersonaRunPath}/stop`,
      "ci_rerun",
      "task_cancel",
      // Handoff stages its bundle with this before the import, which is the sensitive step.
      "t3_attachment_prepare_upload",
      "t3_pending_request",
      "t3_project_clone",
      "t3_queue",
      "t3_thread_configure",
      "t3_thread_interrupt",
      "t3_thread_send",
      "t3_thread_send_attachments",
      "t3_thread_launch",
      "t3_thread_organize",
      "t3_thread_update",
    ]),
    ...from("sensitive", [peerPairingDispatch, "t3_thread_import", "t3_project_delete"]),
    ["t3_project_create", projectCreate],
    ["t3_project_update", projectUpdate],
    ["t3_thread_transfer", safeMcpActions(["fork", "merge_back", "status"])],
  ]),
  workflow: new Map([
    ...from("read", [
      "issues.list",
      "issues.read",
      "pullRequests.list",
      "pullRequests.listPage",
      "pullRequests.read",
    ]),
    ...from("sensitive", [
      "issues.comment",
      "issues.setState",
      "issues.create",
      "pullRequests.comment",
      "pullRequests.act",
    ]),
  ]),
  local: new Map(
    from("sensitive", [
      "orchestrator.reconcile",
      "orchestrator.handoff",
      "recipe.post",
      "cross-workspace.grant",
      "cross-workspace.revoke",
    ]),
  ),
};

export const knownDispatch = (surface: DispatchSurface, name: string) =>
  registry[surface].has(name);

export const dispatchUsesPayload = (surface: DispatchSurface, name: string) =>
  typeof registry[surface].get(name) === "function";

export const dispatchKind = (surface: DispatchSurface, name: string, args: unknown) => {
  const kind = registry[surface].get(name) ?? "sensitive";
  return typeof kind === "function" ? kind(args) : kind;
};

/** A read-only catalog hint never grants authority. */
export const sensitiveAction = (input: {
  readonly name: string;
  readonly args: unknown;
  readonly surface?: DispatchSurface;
  readonly remote?: boolean;
  readonly roleChange?: boolean;
}): boolean => {
  const { name, args } = input;
  const kind = dispatchKind(
    input.surface ?? (knownDispatch("local", name) ? "local" : "mcp"),
    name,
    args,
  );
  return (
    input.roleChange === true ||
    kind === "sensitive" ||
    kind === "media-person" ||
    kind === "proof" ||
    kind === "attested" ||
    kind === "runtime-question" ||
    (input.remote === true &&
      (name === "t3_project_delete" ||
        (name === "banneret_thread_move" && field(args, "action") === "move")))
  );
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, member]) => [key, canonical(member)]),
    );
  }
  return value;
}

export const payloadHash = (payload: unknown) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(canonical(payload)) ?? "null")
    .digest("hex");

export const SensitiveCallApproval = Context.Reference<
  | {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly payloadHash?: string;
    }
  | undefined
>("banneret/SensitiveCallApproval", { defaultValue: () => undefined });

export const approvalMatches = (
  approval: Context.Service.Shape<typeof SensitiveCallApproval>,
  name: string,
  args: unknown,
) => approval?.name === name && approval.payloadHash === payloadHash(args);

export const sensitiveApprovalRequired = "A confirmed device must approve this exact action.";

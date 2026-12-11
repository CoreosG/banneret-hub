// Banneret Hub: the words and rules of the Safeguards screen and the member's line
// (docs/hub/map/roles-and-permissions.md#safeguards).
import {
  BanneretRoleSafeguards,
  banneretSafeguardToolKey,
  defaultSafeguardExpiryMinutes,
  type BanneretSafeguards,
  type McpGatewayServers,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { countLabel } from "./countLabel";

/**
 * The Hub's built-in write tools: the ones an agent's call can be held for. A role's list may name
 * any tool; these are the ones the Add list offers.
 */
export const SAFEGUARD_BUILTIN_TOOLS: Readonly<Record<string, string>> = {
  banneret_thread_move: "Move a thread",
  banneret_chat_post: "Post to a channel",
  banneret_chat_reply: "Reply in a channel thread",
  banneret_chat_ask: "Ask a person in chat",
  banneret_chat_progress: "Post a progress update",
  banneret_agent_ask: "Ask another agent",
  banneret_agent_answer: "Answer another agent",
  banneret_handoff_offer: "Offer a hand-off",
  banneret_recipe_propose: "Propose a recipe",
  banneret_recipe_approval: "Publish a recipe",
  banneret_lease_take: "Take a task lease",
  banneret_lease_release: "Release a task lease",
  banneret_lease_withdraw: "Withdraw a lease request",
  banneret_orchestrator: "Change orchestrators",
  banneret_pause: "Pause or resume work",
  banneret_usage_switch: "Switch provider when usage runs low",
  banneret_sandbox_request: "Request a sandbox",
  banneret_sandbox_change_files: "Change files in a sandbox",
  banneret_sandbox_cancel: "Cancel a sandbox",
  banneret_skills_propose: "Propose a skill",
  banneret_memory_propose: "Propose a memory",
  banneret_memory_flag: "Flag a memory",
  banneret_memory_triage: "Triage memory candidates",
  banneret_memory_use: "Record a memory as used",
  t3_mcp_server_update: "Change MCP servers",
  t3_environment_preferences_update: "Change machine preferences",
  t3_environment_unlink: "Unlink a machine",
  t3_project_clone: "Clone a project",
  t3_project_delete: "Delete a project",
  t3_thread_launch: "Start a new thread",
  create_threads: "Start several threads",
  t3_thread_send: "Send a message to another thread",
  t3_thread_send_attachments: "Send files to another thread",
  t3_thread_handoff: "Move a thread to another machine",
  delegate_task: "Delegate a task to another agent",
  schedule_task: "Schedule a task",
  run_scheduled_task_now: "Run a scheduled task now",
  delete_scheduled_task: "Delete a scheduled task",
  create_issue: "File an issue",
  comment_on_issue: "Comment on an issue",
  set_issue_state: "Close or reopen an issue",
  pull_request_create: "Open a pull request",
  pull_request_update: "Update a pull request",
  pull_request_respond: "Reply on a pull request",
  pull_request_review: "Review a pull request",
  pull_request_merge: "Merge a pull request",
  ci_rerun: "Run CI again",
  preview_act: "Click and type in the browser preview",
  preview_evaluate: "Run a script in the browser preview",
};

/** An MCP server this Hub knows: `name` goes into the key, `title` is what people read. */
export interface McpServerChoice {
  readonly name: string;
  readonly title: string;
  /** Its calls do not pass through the Hub, so nothing can hold them. */
  readonly unenforced?: boolean;
}

/**
 * The company's servers and this machine's own, each under the name a role's list keys it by. A
 * company server's calls always pass through the Hub. The member's own do only through the gateway;
 * until the gateway has answered, nothing is said about them.
 */
export function knownMcpServers(
  company: ReadonlyArray<{ readonly sourceId: string; readonly title: string }>,
  own: ReadonlyArray<string>,
  gateway: McpGatewayServers | null,
): ReadonlyArray<McpServerChoice> {
  const theirs: ReadonlyArray<McpServerChoice> = company.map((source) => ({
    name: source.sourceId.toLowerCase(),
    title: source.title,
  }));
  const mine = own.flatMap((name): ReadonlyArray<McpServerChoice> => {
    const key = name.toLowerCase();
    // `co-` is the company's prefix: such a key would name a company server.
    if (key.startsWith("co-") || theirs.some((server) => server.name === key)) return [];
    const listed = gateway?.servers.find((server) => server.name === name);
    const routed =
      gateway?.enabled === true &&
      listed?.unavailable === undefined &&
      listed?.signIn === "signed-in";
    return [{ name: key, title: name, ...(gateway && !routed ? { unenforced: true } : {}) }];
  });
  return [...theirs, ...mine].filter((server) => typedToolKey(server.name) !== null);
}

const words = (name: string) => name.replace(/[_.-]+/g, " ");
const sentence = (text: string) => text.replace(/^./, (first) => first.toUpperCase());

export function describeToolKey(key: string, servers: ReadonlyArray<McpServerChoice>) {
  if (!key.startsWith("mcp:"))
    return {
      name: SAFEGUARD_BUILTIN_TOOLS[key] ?? sentence(words(key.replace(/^banneret_/, ""))),
      kind: "Built-in tool",
    };
  const [server = "", tool] = key.slice("mcp:".length).split("/");
  const known = servers.find((choice) => choice.name === server);
  const title = known?.title ?? sentence(words(server));
  return {
    ...(tool === undefined
      ? { name: title, kind: "MCP server · every tool" }
      : { name: `${title} · ${words(tool)}`, kind: "One tool of an MCP server" }),
    ...(known?.unenforced ? { unenforced: true } : {}),
  };
}

/** The key for a typed `server` or `server/tool`; null when it cannot be one. */
export function typedToolKey(text: string): string | null {
  const key = "mcp:" + text.trim();
  return banneretSafeguardToolKey.test(key) ? key : null;
}

const decodeRole = Schema.decodeUnknownOption(BanneretRoleSafeguards);

function filledIn(role: BanneretRoleSafeguards | undefined): BanneretSafeguards {
  return {
    approvals: {
      expiryMinutes: role?.approvals?.expiryMinutes ?? defaultSafeguardExpiryMinutes,
      tools: role?.approvals?.tools ?? {},
    },
    deviceConfirmation: role?.deviceConfirmation ?? false,
    crossWorkspaceGrants: role?.crossWorkspaceGrants ?? false,
  };
}

export const askFirstKeys = (safeguards: BanneretSafeguards) =>
  Object.entries(safeguards.approvals.tools).flatMap(([key, value]) =>
    value === "ask" ? [key] : [],
  );

/** A role's stored safeguards, filled in. Null when this Hub cannot read what is stored. */
export function readRoleSafeguards(stored: unknown): BanneretSafeguards | null {
  if (stored === undefined) return filledIn(undefined);
  return Option.getOrNull(Option.map(decodeRole(stored), filledIn));
}

/** What a save sends: `{}` when every control is at its default, else the whole object. */
export function safeguardsToSave(safeguards: BanneretSafeguards): BanneretRoleSafeguards {
  return Object.keys(safeguards.approvals.tools).length === 0 &&
    !safeguards.deviceConfirmation &&
    !safeguards.crossWorkspaceGrants
    ? {}
    : safeguards;
}

/** Whether two safeguards do the same thing. An expiry with nothing listed does nothing. */
export function sameSafeguards(a: BanneretSafeguards, b: BanneretSafeguards) {
  const keys = Object.keys(a.approvals.tools);
  return (
    a.deviceConfirmation === b.deviceConfirmation &&
    a.crossWorkspaceGrants === b.crossWorkspaceGrants &&
    keys.length === Object.keys(b.approvals.tools).length &&
    keys.every((key) => a.approvals.tools[key] === b.approvals.tools[key]) &&
    (keys.length === 0 || a.approvals.expiryMinutes === b.approvals.expiryMinutes)
  );
}

/** The short line under a role in the rail. */
export function safeguardsSummary(safeguards: BanneretSafeguards) {
  const asks = askFirstKeys(safeguards).length;
  return [
    ...(asks ? [`${asks} ask first`] : []),
    ...(safeguards.deviceConfirmation ? ["devices"] : []),
    ...(safeguards.crossWorkspaceGrants ? ["reach"] : []),
  ].join(" · ");
}

/** The member's one line, or null when their role turns nothing on. */
export function memberSafeguardsLine(safeguards: BanneretSafeguards) {
  const asks = askFirstKeys(safeguards).length;
  const on = [
    ...(asks
      ? [
          `${countLabel(asks, "tool")} ${asks === 1 ? "asks" : "ask"} first (${safeguards.approvals.expiryMinutes} min)`,
        ]
      : []),
    ...(safeguards.deviceConfirmation ? ["Device confirmation"] : []),
    ...(safeguards.crossWorkspaceGrants ? ["Reach across workspaces"] : []),
  ];
  return on.length ? `Your company turned on: ${on.join(", ")}.` : null;
}

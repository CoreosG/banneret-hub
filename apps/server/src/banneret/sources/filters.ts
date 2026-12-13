// Banneret Hub: which of a company source's tools a thread's agent gets, read from the naming convention
// `<prefix><capability>_<verb>` (docs/banneret/agents.md) and any reviewed extra tools.
import { DELEGATED_RELEASE_TOOL, type RelayCapability } from "@t3tools/contracts";

import type { CompanySource } from "./ownership.ts";

const CAPABILITIES: ReadonlyArray<RelayCapability> = [
  "tasks",
  "skills",
  "memory",
  "chat",
  "search",
  "health",
  "changes",
  "identity",
  "repoAccess",
];

/**
 * A person's own button press: `memory_person_*`, and releasing someone else's claim. No agent gets
 * these, whatever the prefix or owner.
 */
export const isPersonTool = (name: string) => {
  const lower = name.toLowerCase();
  return lower.includes("memory_person_") || lower.endsWith(DELEGATED_RELEASE_TOOL);
};

/**
 * A tool name split at the source's prefix. `contract` is the name without the prefix, its capability part
 * (and a `banneret_` before it) in lower case, so `forge_repoAccess_list` reads as `repoaccess_list`.
 * Undefined when the name does not start with the prefix.
 */
const split = (name: string, prefix: string) => {
  if (!name.startsWith(prefix)) return undefined;
  const bare = name.slice(prefix.length);
  const match = /^(banneret_)?([a-z]+)_/i.exec(bare);
  const capability = match
    ? CAPABILITIES.find((owned) => owned.toLowerCase() === match[2]!.toLowerCase())
    : undefined;
  return {
    capability,
    contract:
      match && capability
        ? `${match[1] ? "banneret_" : ""}${capability.toLowerCase()}${bare.slice(match[0].length - 1)}`
        : bare,
  };
};

/** The contract name of a source's tool (`tasks_read`), or undefined without the source's prefix. */
export const contractName = (name: string, prefix: string) => split(name, prefix)?.contract;

/** The capability a tool name belongs to. A `banneret_<capability>_` name counts, as the kit's memory tools do. */
export const capabilityOfTool = (name: string, prefix: string) =>
  (split(name, prefix) ?? split(name, ""))?.capability;

/**
 * Whether a thread may see a source's tool. A tool of a capability the source does not own here is
 * hidden. A tool of no capability passes through.
 */
export const offeredToThread = (
  name: string,
  source: Pick<CompanySource, "prefix" | "owns" | "managed">,
) => {
  if (isPersonTool(name)) return false;
  const capability = capabilityOfTool(name, source.prefix);
  if (capability && !source.owns.includes(capability)) return false;
  if (!source.managed) return true;
  if (source.managed.missingTools?.includes(name)) return false;
  const contract = contractName(name, source.prefix);
  return (
    !!contract &&
    ((!!capability && REQUIRED[capability].includes(contract)) ||
      source.managed.tools?.includes(name) === true)
  );
};

/** Contract tools that write, whatever a source says of them: each needs write access and approval. */
const WRITES: ReadonlySet<string> = new Set([
  "tasks_claim",
  "tasks_release",
  "chat_post",
  "chat_reply",
  "repoaccess_grant",
  "repoaccess_revoke",
  "changes_request_review",
]);
export const isContractWrite = (name: string, prefix: string) =>
  WRITES.has(contractName(name, prefix) ?? "");

// The names the plugin kit (docs/banneret/plugins.md) and the relay's source check agree on. Chat has no
// tool contract, and agents never call health.
export const REQUIRED: Record<RelayCapability, ReadonlyArray<string>> = {
  tasks: ["tasks_list_boards", "tasks_list_tasks", "tasks_read", "tasks_claim", "tasks_release"],
  skills: ["skills_list", "skills_get"],
  memory: [
    "banneret_memory_search",
    "banneret_memory_read",
    "banneret_memory_use",
    "banneret_memory_propose",
    "banneret_memory_flag",
  ],
  chat: [],
  search: ["search_query"],
  health: [],
  changes: [
    "changes_list_for_task",
    "changes_read",
    "changes_checks",
    "changes_approval",
    "changes_approvers",
    "changes_request_review",
  ],
  identity: ["identity_list_members", "identity_is_member", "identity_second_factor"],
  // `repoaccess_grant` and `repoaccess_revoke` are optional: not every provider can grant access.
  repoAccess: ["repoaccess_list", "repoaccess_can_read"],
};

export type MissingTools = Partial<Record<RelayCapability, ReadonlyArray<string>>>;

/**
 * The required tools missing from a source's list, with its prefix, for each capability it owns here.
 * A capability with every required tool is absent.
 */
export const missingTools = (
  source: Pick<CompanySource, "prefix" | "owns">,
  listed: Iterable<string>,
): MissingTools => {
  const have = new Set<string>();
  for (const name of listed) {
    const contract = contractName(name, source.prefix);
    if (contract !== undefined) have.add(contract);
  }
  const missing: MissingTools = {};
  for (const capability of source.owns) {
    const lacking = REQUIRED[capability].filter((tool) => !have.has(tool));
    if (lacking.length) missing[capability] = lacking.map((tool) => source.prefix + tool);
  }
  return missing;
};

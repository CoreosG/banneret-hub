// Banneret Hub: which of a company source's tools a thread's agent gets, read from the naming convention
// `<prefix><capability>_<verb>` (docs/banneret/agents.md). No per-source tool list.
import type { RelayCapability } from "@t3tools/contracts";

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

/** `memory_person_*` is the person's own button press. No agent gets it, whatever the prefix or owner. */
export const isPersonTool = (name: string) => name.toLowerCase().includes("memory_person_");

/** The capability a tool name belongs to. A `banneret_<capability>_` name counts, as the kit's memory tools do. */
const capabilityOfTool = (name: string, prefix: string) => {
  const bare = (prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name)
    .toLowerCase()
    .replace(/^banneret_/, "");
  // Tool names are lower case, so `repoAccess` tools start with `repoaccess_`.
  return CAPABILITIES.find((capability) => bare.startsWith(`${capability.toLowerCase()}_`));
};

/**
 * Whether a thread may see a source's tool. A tool of a capability the source provides but does not
 * own here is hidden. A tool of no capability passes through.
 */
export const offeredToThread = (
  name: string,
  source: Pick<CompanySource, "prefix" | "provides" | "owns">,
) => {
  if (isPersonTool(name)) return false;
  const capability = capabilityOfTool(name, source.prefix);
  return !capability || !source.provides.includes(capability) || source.owns.includes(capability);
};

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

/** The required tools missing from a source's list, for the capabilities it owns here. */
export const missingTools = (
  source: Pick<CompanySource, "prefix" | "owns">,
  listed: ReadonlySet<string>,
) =>
  source.owns.flatMap((capability) =>
    REQUIRED[capability].map((tool) => source.prefix + tool).filter((name) => !listed.has(name)),
  );

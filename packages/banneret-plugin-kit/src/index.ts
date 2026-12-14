// oxlint-disable effecttsgo/global-date -- The kit and its bundled checker run without Effect.
import { z } from "zod";
import { BoardCard, Id, OpenToken, TaskRead } from "./tasks.ts";
import { companyTools } from "./company.ts";
import { memoryTools } from "./memory.ts";

export * from "./setupAdapter.ts";

const capability = z.enum([
  "tasks",
  "skills",
  "memory",
  "chat",
  "search",
  "health",
  "changes",
  "identity",
  "repoAccess",
]);
const text = z.string().min(1);

export interface ContractVersion {
  readonly version: number;
  /** Set once the version is deprecated: the last day it is accepted, as YYYY-MM-DD. */
  readonly removalDate?: string;
}
/** The plugin contract versions the checker accepts. docs/banneret/plugin-contract-versions.md. */
export const contractVersions: ReadonlyArray<ContractVersion> = [{ version: 1 }];

export function checkContractVersion(
  version: number,
  today = new Date().toISOString().slice(0, 10),
  versions = contractVersions,
): { refused?: string; warning?: string } {
  const accepted = versions.filter((v) => !v.removalDate || today <= v.removalDate);
  const match = accepted.find((v) => v.version === version);
  if (!match) {
    if (accepted.length === 0)
      return {
        refused: `This plugin uses contract version ${version}. No supported versions remain. Update the checker.`,
      };
    const numbers = accepted.map((v) => v.version);
    return {
      refused: `This plugin uses contract version ${version}. The checker accepts versions ${Math.min(...numbers)} to ${Math.max(...numbers)}.`,
    };
  }
  return match.removalDate
    ? {
        warning: `Plugin contract version ${version} is deprecated. It is accepted until ${match.removalDate}.`,
      }
    : {};
}

/**
 * A plugin's manifest. All nine capabilities are valid for a company source a relay names. A Solo install
 * takes only tasks, skills, memory, chat, search and health.
 */
export const manifestSchema = z
  .object({
    contractVersion: z
      .int({ error: "Set contractVersion to a positive whole number, such as 1." })
      .positive(),
    source: Id,
    description: text,
    auth: z.enum(["per-user-token", "service"]),
    capabilities: z.array(capability).min(1),
    tools: z
      .array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/))
      .max(64)
      .optional(),
    toolPrefix: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    atomicClaim: z.boolean().optional(),
  })
  .refine((m) => !m.capabilities.includes("tasks") || m.atomicClaim !== undefined, {
    message: "Task providers must declare atomicClaim.",
    path: ["atomicClaim"],
  });
/** A company can approve independent tools without assigning a capability. */
export const companyManifestSchema = manifestSchema
  .safeExtend({
    capabilities: z.array(capability),
  })
  .strict()
  .refine(
    (m) => m.capabilities.length > 0 || !!m.tools?.length,
    "Declare capabilities or exact additive tools.",
  )
  .refine(
    (m) =>
      new Set(m.tools).size === (m.tools?.length ?? 0) &&
      (m.tools ?? []).every((tool) => {
        const prefix = m.toolPrefix ?? "";
        return (
          tool.startsWith(prefix) &&
          tool !== prefix &&
          [tool, tool.slice(prefix.length)].every((part) => {
            if (
              /^(?:banneret_|t3_|mcp__|delegate_task$|create_threads$)|memory_person_|tasks_release_delegated$/i.test(
                part,
              )
            )
              return false;
            const owner = capability.options.find((key) =>
              part.toLowerCase().startsWith(key.toLowerCase() + "_"),
            );
            return !owner || m.capabilities.includes(owner);
          })
        );
      }),
    "Use unique, fully prefixed tools belonging to this plugin.",
  );

const name = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const skill = z.object({ name, description: text });
const byTask = z.object({ taskId: Id });
// A repeat with the same key is the same call: same result, no new effect. docs/banneret/plugins.md, Tasks.
const taskWrite = byTask.extend({ idempotencyKey: text.max(128).optional() });

/**
 * A release reason: any token, because the company's list (the relay's workflow document) can change after a
 * release was written. `lost_claim` and `take_failed` are the Hub's own withdrawals, never a release.
 */
export const ReleaseReason = OpenToken.refine(
  (reason) => reason !== "lost_claim" && reason !== "take_failed",
  { message: "lost_claim and take_failed are not release reasons." },
);

const workflowLabel = (max: number) =>
  z
    .string()
    .refine(
      (label) =>
        label.trim() !== "" && Array.from(label).length <= max && !/[\n\r\u2028\u2029]/.test(label),
      { message: `Use a non-blank label on one line, up to ${max} characters.` },
    );

const pauseLabel = workflowLabel(50).refine(
  (label) => {
    const name = label.trim();
    return name !== "." && name !== ".." && !name.includes("/");
  },
  { message: "A pause label cannot be a dot segment or contain a slash." },
);

/** One entry of the workflow document's `release.reasons`. `other` is always accepted and never listed. */
export const ReleaseReasonEntry = z.object({
  id: ReleaseReason.refine((reason) => reason !== "other", {
    message: "other is never listed.",
  }),
  label: workflowLabel(80),
  freeToContinueDefault: z.boolean(),
});

/** The relay's workflow document, as far as it configures release reasons and the pause label. */
export const workflowSchema = z.looseObject({
  release: z.looseObject({ reasons: z.array(ReleaseReasonEntry).max(32).optional() }).optional(),
  leases: z
    .looseObject({
      labels: z.looseObject({ paused: pauseLabel.optional() }).optional(),
    })
    .optional(),
});

/** The workflow document, given alone or inline as `workflow` in a joined capabilities response. */
export function parseWorkflow(input: unknown) {
  const inline = z.looseObject({ workflow: z.unknown() }).safeParse(input).data?.workflow;
  return workflowSchema.parse(inline ?? input);
}

export const tools = {
  tasks_list_boards: {
    input: z.object({}),
    output: z.object({ boards: z.array(z.object({ id: Id, title: text })) }),
  },
  tasks_list_tasks: {
    input: z.object({ boardId: Id }),
    output: z.object({ tasks: z.array(BoardCard) }),
  },
  tasks_read: { input: byTask, output: TaskRead },
  tasks_claim: {
    input: taskWrite.extend({ machineLabel: text.max(80).optional() }),
    output: z.object({ status: z.enum(["claimed", "conflict"]) }),
  },
  tasks_release: {
    input: taskWrite.extend({
      reason: ReleaseReason,
      note: text.max(2048).optional(),
      freeToContinue: z.boolean(),
    }),
    output: z.object({ status: z.enum(["released", "not_holder"]) }),
  },
  // Releases someone else's claim, only while it is still the one named. docs/banneret/plugins.md.
  tasks_release_delegated: {
    input: taskWrite.extend({
      claim: text.max(128),
      holderId: Id,
      reason: ReleaseReason,
      note: text.max(2048).optional(),
      freeToContinue: z.boolean(),
    }),
    output: z.object({ status: z.enum(["released", "claim_changed", "refused"]) }),
  },
  skills_list: { input: z.object({}), output: z.object({ skills: z.array(skill) }) },
  skills_get: { input: z.object({ name }), output: skill.extend({ text }) },
  // The shape of the Hub's own knowledge search, which a source's search replaces.
  search_query: {
    input: z.object({ query: text.max(256) }),
    output: z.object({ data: z.string() }),
  },
  ...memoryTools,
  ...companyTools,
} as const;

type ToolName = keyof typeof tools;

/**
 * The tools of each capability with a tool contract. A provider must offer the required ones; the
 * optional ones only where it can do what they do.
 */
export const capabilityTools = {
  tasks: {
    required: [
      "tasks_list_boards",
      "tasks_list_tasks",
      "tasks_read",
      "tasks_claim",
      "tasks_release",
    ],
    optional: ["tasks_release_delegated"],
  },
  skills: { required: ["skills_list", "skills_get"], optional: [] },
  search: { required: ["search_query"], optional: [] },
  memory: {
    required: [
      "banneret_memory_search",
      "banneret_memory_read",
      "banneret_memory_use",
      "banneret_memory_propose",
      "banneret_memory_flag",
    ],
    optional: [],
  },
  changes: {
    required: [
      "changes_list_for_task",
      "changes_read",
      "changes_checks",
      "changes_approval",
      "changes_approvers",
      "changes_request_review",
    ],
    optional: [],
  },
  identity: {
    required: ["identity_list_members", "identity_is_member", "identity_second_factor"],
    optional: [],
  },
  repoAccess: {
    required: ["repoaccess_list", "repoaccess_can_read"],
    optional: ["repoaccess_is_private", "repoaccess_grant", "repoaccess_revoke"],
  },
} as const satisfies Partial<
  Record<
    z.infer<typeof capability>,
    { required: readonly ToolName[]; optional: readonly ToolName[] }
  >
>;

const capabilityOf = (tool: ToolName) =>
  (Object.keys(capabilityTools) as Array<keyof typeof capabilityTools>).find((owner) => {
    const names: readonly string[] = [
      ...capabilityTools[owner].required,
      ...capabilityTools[owner].optional,
    ];
    return names.includes(tool);
  });
export type ToolInput<N extends ToolName> = z.infer<(typeof tools)[N]["input"]>;
export type ToolOutput<N extends ToolName> = z.infer<(typeof tools)[N]["output"]>;

export function skillUri(skillName: string) {
  return `skill://${name.parse(skillName)}/`;
}

interface Transport {
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ structuredContent?: unknown; isError?: boolean }>;
  readResource(
    uri: string,
  ): Promise<{ contents: ReadonlyArray<{ uri: string; mimeType?: string; text?: string }> }>;
}

export function fakeHub(manifest: z.input<typeof manifestSchema>, transport: Transport) {
  const config = manifestSchema.parse(manifest);
  return {
    async call<N extends ToolName>(tool: N, input: ToolInput<N>): Promise<ToolOutput<N>> {
      const owner = capabilityOf(tool);
      if (!owner || !config.capabilities.includes(owner))
        throw new Error(`Missing capability: ${owner ?? tool}`);
      const result = await transport.callTool(
        (config.toolPrefix ?? "") + tool,
        tools[tool].input.parse(input),
      );
      if (result.isError) throw new Error(`Provider failed: ${tool}`);
      return tools[tool].output.parse(result.structuredContent) as ToolOutput<N>;
    },
    async readSkill(skillName: string) {
      if (!config.capabilities.includes("skills")) throw new Error("Missing capability: skills");
      const uri = skillUri(skillName);
      const { contents } = await transport.readResource(uri);
      const resource = contents.find(
        (item) => item.uri === uri && item.mimeType === "text/markdown",
      );
      return text.parse(resource?.text);
    },
  };
}

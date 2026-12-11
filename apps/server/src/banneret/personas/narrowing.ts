// Banneret Hub: what a persona chat's agent is held to, and what the Hub cannot hold it to. The
// launches are narrowed with this file, and the persona is told the same list, so it never claims
// more. docs/hub/map/orchestrators.md, "What a persona is held to".
import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { isPersonaChatThread } from "@t3tools/contracts";

import type { ClaudeAgentSdkQueryOptions } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";

interface LineageThread {
  readonly id: string;
  readonly lineage: { readonly rootThreadId: string };
}

/** Subagents and forks of persona chats seen since the server started. */
const descendants = new Set<string>();

/** Tells such a thread apart: its id has no persona prefix, but its root's does. */
export function notePersonaLineage({ id, lineage }: LineageThread) {
  if (isPersonaChatThread(lineage.rootThreadId)) descendants.add(id);
}

/** A persona chat, or a thread that came out of one. It carries the conversation, so it is held alike. */
export const isPersonaSession = (threadId: string) =>
  isPersonaChatThread(threadId) || descendants.has(threadId);

/** Every persona turn is supervised, whatever mode the chat shows. */
export function personaRuntimePolicy(thread: LineageThread) {
  notePersonaLineage(thread);
  return isPersonaSession(thread.id) ? ({ runtimeMode: "approval-required" } as const) : {};
}

interface Limit {
  readonly held: boolean;
  /** Said to the persona, about itself. */
  readonly says: string;
}

export interface ProviderLimits {
  /** Running commands and changing files with the agent's own tools. */
  readonly actions: Limit;
  /** The person's saved permission rules, hooks and plugins. */
  readonly rules: Limit;
  /** MCP servers from the person's settings and the agent's config files. */
  readonly mcp: Limit;
  /** The agent's memory and the person's instruction files. */
  readonly memory: Limit;
}

const held = (says: string): Limit => ({ held: true, says });
const open = (says: string): Limit => ({ held: false, says });

/** A provider not listed here is held to none of this. */
const OTHER: ProviderLimits = {
  actions: open("The Hub cannot check what this agent runs without asking."),
  rules: open("The person's own permission rules still apply."),
  mcp: open("MCP servers in this agent's own config files may still be connected."),
  memory: open("This agent's own memory and the person's instruction files still apply."),
};

const PROVIDERS: Readonly<Record<string, ProviderLimits>> = {
  claudeAgent: {
    actions: held(
      "You ask before you run a command or change a file, whatever mode the chat shows. Tools that reach other sessions or schedule work are off.",
    ),
    rules: held(
      "The person's own Claude permission rules, hooks and plugins are not loaded. A company's managed Claude settings still apply.",
    ),
    mcp: held("No MCP server from the person's settings or Claude config files is connected."),
    memory: held("Claude's memory is off, and no CLAUDE.md outside this folder is read."),
  },
  codex: {
    actions: open(
      "Codex asks before it changes anything, but can read files outside this folder without asking.",
    ),
    rules: open("Command rules the person saved in Codex still apply."),
    mcp: held("No MCP server from the person's settings or Codex config is connected."),
    memory: open(
      "The Hub asks Codex to turn its memory off, but cannot check that it did, and Codex still reads the person's own AGENTS.md.",
    ),
  },
  // The driver behind both Cursor and Grok Build.
  cursor: {
    actions: held(
      "You can read, search and use the Hub's tools. You cannot run commands or change files here, because Cursor cannot ask the person first.",
    ),
    rules: open(
      "The Hub loads none of the person's Cursor settings files, but cannot check which rules come with their account.",
    ),
    mcp: held(
      "No MCP server from the person's settings or any mcp.json is connected. Servers set by their team or device management still are.",
    ),
    memory: open("The Hub cannot turn off anything Cursor or Grok Build remembers."),
  },
  opencode: {
    actions: held("OpenCode asks before it runs a command, changes a file or leaves this folder."),
    rules: open("The person's OpenCode config and plugins still apply."),
    mcp: open(
      "MCP servers in the person's OpenCode config are switched off, except on an OpenCode server they run themselves.",
    ),
    memory: open("OpenCode still reads the person's own instruction files."),
  },
  antigravity: {
    actions: open("The Hub cannot check what Antigravity runs without asking."),
    rules: open("The person's Antigravity rules still apply."),
    mcp: held("No MCP server from the person's settings or Antigravity config is connected."),
    memory: open(
      "Antigravity still reads the person's own instruction files, and the Hub cannot turn off anything it remembers.",
    ),
  },
};

export const providerLimits = (driver: string): ProviderLimits =>
  (Object.hasOwn(PROVIDERS, driver) ? PROVIDERS[driver] : undefined) ?? OTHER;

/** The section of a persona's instructions that says what is and is not limited. */
export function limitsSection(driver: string): ReadonlyArray<string> {
  const limits = Object.values(providerLimits(driver));
  const list = (heading: string, wanted: boolean) => {
    const rows = limits.filter((limit) => limit.held === wanted);
    return rows.length === 0 ? [] : ["", heading, ...rows.map((limit) => `- ${limit.says}`)];
  };
  return [
    "## What is limited in this chat",
    "",
    "If someone asks what you can reach, run or remember here, answer from this section only.",
    ...list("Limited:", true),
    ...list("Not limited. Say so when it matters, and never claim otherwise:", false),
    "",
  ];
}

/** Claude's own tools that act outside the chat: other sessions, schedules, notifications. */
const AWAY_TOOLS = [
  "CronCreate",
  "CronDelete",
  "CronList",
  "ListAgents",
  "PushNotification",
  "RemoteTrigger",
  "ScheduleWakeup",
  "SendMessage",
];
/** What a person's settings file may carry that sign-in needs. Nothing else of it is loaded. */
const SIGN_IN_SETTINGS = [
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "forceLoginMethod",
  "forceLoginOrgUUID",
  "gcpAuthRefresh",
];
const SIGN_IN_ENV =
  /^(?:ANTHROPIC|AWS|GOOGLE|VERTEX|CLOUD_ML|CLAUDE_CODE_(?:USE|SKIP|CLIENT))_|^(?:HTTPS?|NO)_PROXY$|^NODE_EXTRA_CA_CERTS$/i;

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : {};

/** The instruction files Claude would pick up from these folders. */
const instructionFiles = (folder: string) => {
  const root = folder.replace(/[/\\]$/, "");
  return [
    `${root}/AGENTS.md`,
    `${root}/CLAUDE.md`,
    `${root}/CLAUDE.local.md`,
    `${root}/.claude/CLAUDE.md`,
    `${root}/.claude/rules/**`,
  ];
};

/**
 * A persona's Claude session. Only the settings in its own folder are loaded, so none of the
 * person's rules, hooks, plugins, skills or CLAUDE.md come with it; sign-in is carried over from
 * their settings file. `home` is Claude's config folder, `above` every folder over the chat's.
 */
export function narrowClaude(
  options: ClaudeAgentSdkQueryOptions,
  personSettings: unknown,
  home: string,
  above: ReadonlyArray<string>,
): ClaudeAgentSdkQueryOptions {
  const own = record(personSettings);
  const {
    permissions: _permissions,
    hooks: _hooks,
    enabledPlugins: _enabledPlugins,
    ...inline
  } = record(options.settings);
  const signIn = Object.fromEntries(
    SIGN_IN_SETTINGS.flatMap((key) => (own[key] === undefined ? [] : [[key, own[key]]])),
  );
  const memoryOff = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  const {
    // The person's launch arguments, plugin folders and extra folders stay out.
    additionalDirectories: _directories,
    allowDangerouslySkipPermissions: _skip,
    extraArgs,
    plugins: _plugins,
    ...rest
  } = options;
  const thinking = extraArgs?.["thinking-display"];
  return {
    ...rest,
    ...(thinking === undefined ? {} : { extraArgs: { "thinking-display": thinking } }),
    env: {
      ...options.env,
      ...Object.fromEntries(
        Object.entries(record(own.env)).filter(
          (entry): entry is [string, string] =>
            SIGN_IN_ENV.test(entry[0]) && typeof entry[1] === "string",
        ),
      ),
      ...memoryOff,
    },
    // `project` is what loads the persona's CLAUDE.md and skills from its folder.
    settingSources: ["project"],
    settings: {
      ...inline,
      ...signIn,
      env: { ...record(inline.env), ...memoryOff },
      autoMemoryEnabled: false,
      autoDreamEnabled: false,
      claudeMdExcludes: [
        `${home}/CLAUDE.md`,
        `${home}/rules/**`,
        ...above.flatMap(instructionFiles),
      ],
    } as ClaudeSdk.Settings,
    permissionMode: options.permissionMode === "plan" ? "plan" : "default",
    allowedTools: (options.allowedTools ?? []).filter((tool) => tool.startsWith("mcp__t3-code__")),
    disallowedTools: [...(options.disallowedTools ?? []), ...AWAY_TOOLS],
  };
}

/**
 * A persona's Codex thread. Codex does not say whether one app-server honours these per thread, so
 * nothing here is claimed as held.
 */
export const personaCodexConfig = {
  "features.apps": false,
  "features.hooks": false,
  "features.memories": false,
  "features.plugins": false,
  "memories.generate_memories": false,
  "memories.use_memories": false,
} as const;

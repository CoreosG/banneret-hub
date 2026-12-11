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

/** The same, asked of the thread's own record: true before anything has noted it. */
export const isPersonaThread = ({ id, lineage }: LineageThread) =>
  isPersonaChatThread(id) || isPersonaChatThread(lineage.rootThreadId);

/** Tells such a thread apart: its id has no persona prefix, but its root's does. */
export function notePersonaLineage(thread: LineageThread) {
  if (isPersonaThread(thread)) descendants.add(thread.id);
}

/** A persona chat, or a thread that came out of one. It carries the conversation, so it is held alike. */
export const isPersonaSession = (threadId: string) =>
  isPersonaChatThread(threadId) || descendants.has(threadId);

/**
 * Every persona turn is supervised, whatever mode the chat shows, and asks for a session without
 * the person's own provider settings.
 */
export function personaRuntimePolicy(thread: LineageThread) {
  notePersonaLineage(thread);
  return isPersonaSession(thread.id)
    ? ({ runtimeMode: "approval-required", ownSettings: true } as const)
    : {};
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
    memory: open("Codex's memory is off, but Codex still reads the person's own AGENTS.md."),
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
  // As on an OpenCode server the person runs, whose settings the Hub cannot change.
  opencode: {
    actions: held("OpenCode asks before it runs a command, changes a file or leaves this folder."),
    rules: open("The config and plugins of the OpenCode server this chat runs on still apply."),
    mcp: open("MCP servers set up on that OpenCode server may be connected."),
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

/**
 * What changes when the agent runs from a settings folder of the Hub's own instead of the person's.
 * `hasOwnSettings` says which instances can.
 */
const WITH_OWN_SETTINGS: Readonly<Record<string, Partial<ProviderLimits>>> = {
  opencode: {
    rules: open(
      "None of the person's OpenCode config or plugins is loaded, but something they chose to always allow earlier may still be allowed.",
    ),
    mcp: held("No MCP server from the person's settings or OpenCode config is connected."),
    memory: held(
      "No instruction file outside this folder is read. An older OpenCode (1.x) can still see skills in the person's .agents and .claude folders.",
    ),
  },
  codex: {
    rules: held(
      "Codex runs from an empty settings folder of the Hub's, so none of the person's saved command rules, hooks or plugins apply. A company's managed Codex settings still do.",
    ),
    memory: held(
      "Codex's memory is off, and no AGENTS.md outside this folder is read. Skills in the person's .agents folder can still be seen.",
    ),
  },
};

/**
 * Whether an instance's agent still signs in from an empty settings folder. Codex does when the Hub
 * holds the sign-in and hands it over at start; a `codex login` is kept in the person's own folder.
 * OpenCode keeps its sign-in apart from its settings, so only a server the person runs cannot.
 */
export const hasOwnSettings = (driver: string, config: unknown) => {
  const { setupMode, serverUrl } = record(config);
  if (driver === "codex") return setupMode === "managed";
  return driver === "opencode" && !(typeof serverUrl === "string" && serverUrl.trim().length > 0);
};

export const providerLimits = (driver: string, ownSettings = false): ProviderLimits => ({
  ...((Object.hasOwn(PROVIDERS, driver) ? PROVIDERS[driver] : undefined) ?? OTHER),
  ...(ownSettings ? WITH_OWN_SETTINGS[driver] : undefined),
});

/** The section of a persona's instructions that says what is and is not limited. */
export function limitsSection(driver: string, ownSettings = false): ReadonlyArray<string> {
  const limits = Object.values(providerLimits(driver, ownSettings));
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
 * A persona's Codex: sent with every thread, and given to its own app-server at start, where
 * codex-cli 0.175.0 was seen to apply them. `project_root_markers` empty stops it reading AGENTS.md
 * above the chat's folder. Supervision is not here: Codex refuses `approval_policy = "untrusted"`
 * in config, so each turn carries it.
 */
export const personaCodexConfig = {
  "features.apps": false,
  "features.hooks": false,
  "features.memories": false,
  "features.plugins": false,
  "memories.generate_memories": false,
  "memories.use_memories": false,
  project_root_markers: [] as Array<string>,
  sandbox_mode: "read-only",
};

/**
 * The same settings as launch arguments, after any the instance already has. A feature is also
 * named with `--disable`: an `--enable` among the instance's arguments beats a `-c` setting.
 */
export const personaCodexLaunchArgs = (launchArgs: string) =>
  [
    launchArgs,
    ...Object.entries(personaCodexConfig).flatMap(([key, value]) => [
      `-c ${JSON.stringify(`${key}=${JSON.stringify(value)}`)}`,
      ...(key.startsWith("features.") ? [`--disable ${key.slice("features.".length)}`] : []),
    ]),
  ]
    .filter(Boolean)
    .join(" ");

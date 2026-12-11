// Banneret Hub: what a persona session leaves out of the person's own agent setup. Their settings,
// hooks, plugins, instruction files and provider memory stay out; how to reach the model, and what
// they forbid, stay. The full list: docs/hub/map/orchestrators.md, "What a persona session leaves out".
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ClaudeAgentSdkQueryOptions } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";

/** Codex's switches for its own memory: read none, write none. */
export const PERSONA_CODEX_CONFIG = {
  "memories.use_memories": false,
  "memories.generate_memories": false,
} as const;

/** Claude's tools that act on the person's account, or wake the session later. */
const LEFT_OUT_TOOLS = [
  "CronCreate",
  "CronDelete",
  "PushNotification",
  "RemoteTrigger",
  "ScheduleWakeup",
];

/** The user settings that say how to reach the model. */
const CONNECTION = [
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "gcpAuthRefresh",
  "forceLoginMethod",
  "forceLoginOrgUUID",
  "modelOverrides",
];

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : {};

/** What a persona session still takes from the person's user settings. */
function keptSettings(user: Readonly<Record<string, unknown>>) {
  const { CLAUDE_CODE_DISABLE_AUTO_MEMORY: _memory, ...env } = record(user.env);
  const { deny, ask } = record(user.permissions);
  return {
    ...Object.fromEntries(CONNECTION.filter((key) => key in user).map((key) => [key, user[key]])),
    env,
    // What they forbid still holds; what they allow without asking does not.
    permissions: { ...(deny ? { deny } : {}), ...(ask ? { ask } : {}) },
    ...(user.sandbox
      ? { sandbox: { ...record(user.sandbox), autoAllowBashIfSandboxed: false } }
      : {}),
  };
}

/** The instruction files in every folder above the chat's own: those are the person's. */
function instructionFilesAbove(folder: string, path: Path.Path): string[] {
  const parent = path.dirname(folder);
  if (parent === folder) return [];
  return [
    ...["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/**"].map((name) =>
      path.join(parent, name),
    ),
    ...instructionFilesAbove(parent, path),
  ];
}

/**
 * Claude's launch options for a persona session: only the chat folder's own files, no memory, and of
 * the person's user settings only what `keptSettings` names. Their settings file is read, never
 * written or logged; one that cannot be read gives nothing.
 */
export const personaClaudeOptions = Effect.fn("BanneretPersonas.claudeOptions")(function* (
  options: ClaudeAgentSdkQueryOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = options.env ?? (yield* HostProcess.Environment);
  const configDir =
    environment.CLAUDE_CONFIG_DIR?.trim() ||
    path.join(environment.HOME || (yield* HostProcess.HomeDirectory), ".claude");
  const user = yield* fs.readFileString(path.join(configDir, "settings.json")).pipe(
    Effect.flatMap(decodeJson),
    Effect.orElseSucceed(() => undefined),
  );
  const kept = keptSettings(record(user));
  const own = record(options.settings);
  return {
    ...options,
    // `project` is the chat folder, where the persona's CLAUDE.md and skills are.
    settingSources: ["project"],
    // A settings file named in the launch arguments cannot take more keys.
    settings:
      typeof options.settings === "string"
        ? options.settings
        : ({
            ...kept,
            ...own,
            env: { ...kept.env, ...record(own.env) },
            permissions: { ...kept.permissions, ...record(own.permissions) },
            autoMemoryEnabled: false,
            claudeMdExcludes: options.cwd ? instructionFilesAbove(options.cwd, path) : [],
          } as NonNullable<ClaudeAgentSdkQueryOptions["settings"]>),
    env: { ...environment, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    disallowedTools: [...new Set([...(options.disallowedTools ?? []), ...LEFT_OUT_TOOLS])],
  } satisfies ClaudeAgentSdkQueryOptions;
});

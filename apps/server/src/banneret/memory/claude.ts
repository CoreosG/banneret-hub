import { resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import * as Effect from "effect/Effect";
import { readClaudeUserSettings } from "../../provider/Drivers/ClaudeSkills.ts";

type Options = { cwd?: string; env?: NodeJS.ProcessEnv; settings?: unknown };

function switches(value: unknown) {
  const settings = value && typeof value === "object" ? value : {};
  const env = "env" in settings ? settings.env : undefined;
  return {
    disabled:
      env && typeof env === "object" && "CLAUDE_CODE_DISABLE_AUTO_MEMORY" in env
        ? env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
        : undefined,
    enabled: "autoMemoryEnabled" in settings ? settings.autoMemoryEnabled : undefined,
    directory: "autoMemoryDirectory" in settings ? settings.autoMemoryDirectory : undefined,
  };
}

// Only suppress a matching note for the default learned file. A custom memory
// directory means the file we discovered may belong to a previous configuration.
export function claudeLearnedDisabled(options: Options, effective: unknown, home?: unknown) {
  if (typeof options.settings === "string") return true;
  const inline = switches(options.settings);
  const project = switches(effective);
  const user = switches(home);
  const disabled =
    inline.disabled ??
    project.disabled ??
    user.disabled ??
    options.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  if (inline.directory ?? project.directory ?? user.directory) return true;
  if (disabled != null && disabled !== "")
    return !["0", "false", "no", "off"].includes(String(disabled).toLowerCase());
  return (inline.enabled ?? project.enabled ?? user.enabled) === false;
}

export const readClaudeMemoryDisabled = Effect.fn("MemoryMode.claudeSettings")(function* (
  options: Options,
  customHome: boolean,
  homePath: string,
) {
  // The SDK resolves "user" against the host process, not the selected account.
  const resolved = yield* Effect.tryPromise({
    try: () =>
      resolveSettings({
        ...(options.cwd ? { cwd: options.cwd } : {}),
        settingSources: customHome ? ["project", "local"] : ["user", "project", "local"],
      }),
    catch: () => "settings-unavailable" as const,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (!resolved) return true;
  const home = customHome
    ? yield* readClaudeUserSettings({ homePath }, options.cwd, options.env ?? {})
    : undefined;
  return claudeLearnedDisabled(options, resolved.effective, home);
});

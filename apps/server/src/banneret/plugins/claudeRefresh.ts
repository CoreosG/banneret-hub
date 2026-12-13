import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

type Plugins = NonNullable<McpProviderSessionConfig["soloPlugins"]>;
type Server = NonNullable<Plugins["pluginClaude"]>[string];

/** Keep the existing Claude process and all non-plugin entries. Each query tracks
 * its own applied revision so a failed change can be retried on the next prompt. */
export function beforeClaudePrompt<T>(
  plugins: Plugins | undefined,
  launched: Record<string, T> | undefined,
  replace: (servers: Record<string, T | Server>) => Promise<{ errors: Record<string, unknown> }>,
) {
  const live = plugins?.liveSolo;
  if (!live || !launched) return () => Effect.void;
  const base = Object.fromEntries(
    Object.entries(launched).filter(
      ([name, entry]) => !Object.is(plugins.pluginClaude?.[name], entry),
    ),
  );
  let applied = live.initial;
  let current: string[] | undefined = Object.keys(plugins.pluginClaude ?? {});
  return Effect.fnUntraced(function* () {
    const revision = live.revision();
    if (revision === applied) return;
    const servers = yield* live.read;
    const names = Object.keys(servers);
    const previous = current;
    if (
      !previous ||
      names.length !== previous.length ||
      names.some((name) => !previous.includes(name))
    ) {
      // A timeout or partial replacement leaves the live list uncertain.
      current = undefined;
      const ok = yield* Effect.tryPromise({
        try: () => replace({ ...servers, ...base }),
        catch: () => "registration failed" as const,
      }).pipe(
        Effect.map((result) => Object.keys(result.errors).length === 0),
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => false),
      );
      if (!ok) {
        yield* Effect.logWarning("Could not refresh Claude workspace plugins. Retrying next turn.");
        return;
      }
      current = names;
    }
    applied = revision;
  });
}

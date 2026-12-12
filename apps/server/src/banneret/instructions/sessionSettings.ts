// Banneret Hub: the first way to bring a provider that does not read AGENTS.md by itself to it
// (docs/hub/map/skills-and-instructions.md#reaching-a-provider-that-does-not-read-agentsmd): the
// provider's own setting, given to each session the Hub starts, with a hook for a session the setting
// cannot reach. No file on the machine changes.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import claude from "../../../../../packages/banneret-plugin-kit/src/providerProfile/profiles/claudeAgent.json" with { type: "json" };
import * as ClaudeAdapterV2 from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { isOutsideThread } from "../sandbox/OutsideThread.ts";
import { sessionHook } from "./sessionHook.ts";

type Settings = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Settings =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `added` under the session's own settings: where both set something, the session's wins. */
function under(added: Settings, own: Settings): Settings {
  const merged: Record<string, unknown> = { ...own };
  for (const [key, value] of Object.entries(added)) {
    const mine = own[key];
    if (mine === undefined) merged[key] = value;
    else if (isRecord(mine) && isRecord(value)) merged[key] = { ...value, ...mine };
  }
  return merged;
}

/** Wraps Claude's query, so the adapter stays as upstream has it. */
export const claudeLayer = Layer.effect(
  ClaudeAdapterV2.ClaudeAgentSdkQueryRunner,
  Effect.gen(function* () {
    const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
    return {
      ...runner,
      open: Effect.fn("ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.open")(function* (
        input: Parameters<typeof runner.open>[0],
      ) {
        const { settings, hooks } = input.options;
        // A chat run outside the workspace sandbox is told nothing about this machine's files.
        const hook =
          input.options.cwd && !isOutsideThread(input.threadId)
            ? yield* Effect.promise(() => sessionHook(input.options))
            : undefined;
        return yield* runner.open({
          ...input,
          options: {
            ...input.options,
            // A settings file named in the launch arguments cannot take more keys.
            ...(typeof settings === "string"
              ? {}
              : {
                  settings: under(
                    claude.instructions.hubSessionSettings.value,
                    (settings ?? {}) as Settings,
                  ) as NonNullable<typeof settings>,
                }),
            ...(hook
              ? {
                  hooks: {
                    ...hooks,
                    UserPromptSubmit: [...(hooks?.UserPromptSubmit ?? []), { hooks: [hook] }],
                  },
                }
              : {}),
          },
        });
      }),
    };
  }),
);

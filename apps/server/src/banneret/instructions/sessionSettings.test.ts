import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ClaudeAdapterV2 from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { claudeLayer } from "./sessionSettings.ts";

const asked = { options: { instructionFiles: "claude-md-and-agents-md" } };

it.effect("adds the AGENTS.md setting to a session, under the session's own settings", () =>
  Effect.gen(function* () {
    const sent: unknown[] = [];
    const standIn = Layer.mock(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner)({
      open: (input) =>
        Effect.sync(() => {
          sent.push(input.options.settings);
          return {} as never;
        }),
    });
    const own = {
      showThinkingSummaries: true,
      pluginConfigs: { "agents-md@builtin": { options: { instructionFiles: "claude-md" } } },
    };
    yield* Effect.gen(function* () {
      const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
      for (const settings of [undefined, own, "/home/me/settings.json"])
        yield* runner.open({ threadId: "thread-1", options: { settings } } as never);
      yield* runner.open({
        threadId: "persona-chat-00000000-0000-4000-8000-000000000000",
        options: {},
      } as never);
    }).pipe(Effect.provide(claudeLayer.pipe(Layer.provide(standIn))));
    expect(sent).toEqual([
      { pluginConfigs: { "cc-plugin-agents-md@builtin": asked, "agents-md@builtin": asked } },
      {
        showThinkingSummaries: true,
        pluginConfigs: {
          "cc-plugin-agents-md@builtin": asked,
          // What the person passed stays.
          "agents-md@builtin": own.pluginConfigs["agents-md@builtin"],
        },
      },
      // A settings file is passed on as it is.
      "/home/me/settings.json",
      // A persona's session gets nothing added.
      undefined,
    ]);
  }),
);

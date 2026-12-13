// @effect-diagnostics nodeBuiltinImport:off - one disposable project folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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
        yield* runner.open({ options: { settings } } as never);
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
    ]);
  }),
);

it.effect("adds the session hook beside the adapter's own hooks", () =>
  Effect.gen(function* () {
    const repo = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-layer-"));
        await NodeFSP.writeFile(NodePath.join(folder, "AGENTS.md"), "Be brief.");
        await NodeFSP.writeFile(NodePath.join(folder, "CLAUDE.md"), "Use tabs.");
        return folder;
      }),
      (folder) => Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true })),
    );
    let sent: Record<string, unknown> = {};
    const standIn = Layer.mock(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner)({
      open: (input) =>
        Effect.sync(() => {
          sent = input.options.hooks ?? {};
          return {} as never;
        }),
    });
    yield* Effect.gen(function* () {
      const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
      yield* runner.open({
        threadId: "thread-1",
        options: {
          cwd: repo,
          env: { HOME: repo },
          // A settings file cannot take the setting.
          settings: NodePath.join(repo, "settings.json"),
          hooks: { Stop: [{ hooks: [] }] },
        },
      } as never);
    }).pipe(Effect.provide(claudeLayer.pipe(Layer.provide(standIn))));
    expect(Object.keys(sent)).toEqual(["Stop", "UserPromptSubmit"]);
  }).pipe(Effect.scoped),
);

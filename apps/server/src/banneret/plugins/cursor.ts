import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as OwnCopies from "../sources/ownCopyGuards.ts";

export const layer = Layer.effect(
  CursorAgentSdk.CursorAgentSdkRunner,
  Effect.gen(function* () {
    const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    const open = Effect.fn("CursorPlugins.open")(function* (
      input: CursorAgentSdk.CursorAgentSdkOpenInput,
    ) {
      const plugins = (yield* sessions.read(input.threadId))?.soloPlugins?.pluginCursor;
      const hasPlugins = plugins !== undefined && Object.keys(plugins).length > 0;
      const agent = yield* runner.open(
        hasPlugins
          ? {
              ...input,
              options: {
                ...input.options,
                mcpServers: { ...input.options.mcpServers, ...plugins },
              },
            }
          : input,
      );
      // The SDK replaces the launch server list when a send supplies its own list.
      const send = Effect.fn("CursorPlugins.send")(function* <E>(
        turn: CursorAgentSdk.CursorAgentSdkSendInput<E>,
      ) {
        const current = (yield* sessions.read(input.threadId))?.soloPlugins?.pluginCursor;
        if (!hasPlugins && (current === undefined || Object.keys(current).length === 0)) {
          return yield* agent.send(turn);
        }
        return yield* agent.send({
          ...turn,
          options: {
            ...turn.options,
            mcpServers: { ...turn.options?.mcpServers, ...current },
          },
        });
      });
      return { ...agent, send };
    });
    return { ...runner, open };
  }),
);

export const addHubLaunchGuards = <E, R>(
  runner: Layer.Layer<CursorAgentSdk.CursorAgentSdkRunner, E, R>,
) => Layer.merge(OwnCopies.layer, layer.pipe(Layer.provide(runner)));

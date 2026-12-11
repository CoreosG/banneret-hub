import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";

import { OpenCodeDriver } from "./driver.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import { ownSettingsEnvironment } from "./ownSettings.ts";

/** An OpenCode of the given version whose server never starts; each try records its environment. */
const openCode = (version: string, starts: Array<NodeJS.ProcessEnv>) => {
  const record = (input: { readonly environment?: NodeJS.ProcessEnv }) =>
    Effect.suspend(() => {
      starts.push(input.environment ?? {});
      return Effect.fail(
        new OpenCodeRuntime.OpenCodeRuntimeError({ operation: "start", detail: "stop here" }),
      );
    });
  return Layer.mergeAll(
    IdAllocator.layer,
    McpProviderSessions.layer,
    ProviderLatestVersions.layer,
    TestProviderHost.layer(),
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
    Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, {
      runOpenCodeCommand: () => Effect.succeed({ stdout: version, stderr: "", code: 0 }),
      startOpenCodeServerProcess: record,
      connectToOpenCodeServer: record,
    } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
};

describe("OpenCode without the person's settings", () => {
  const built = (environment: NodeJS.ProcessEnv) =>
    Effect.map(Path.Path, (path) =>
      ownSettingsEnvironment({
        environment,
        personHome: "/home/dev",
        home: "/state/persona-home/session-1",
        cache: "/state/persona-home/cache",
        folder: "/state/chat",
        path,
      }),
    ).pipe(Effect.provide(Path.layer));

  it.effect("looks for settings only in the Hub's folder, and keeps the person's sign-in", () =>
    Effect.gen(function* () {
      const environment = yield* built({
        HOME: "/home/dev",
        PATH: "/usr/bin",
        OPENCODE_CONFIG: "/home/dev/mine.json",
        OPENCODE_CONFIG_DIR: "/home/dev/mine",
        OPENCODE_CONFIG_CONTENT: '{"mcp":{"mine":{}}}',
        XDG_CONFIG_HOME: "/home/dev/cfg",
      });

      expect(environment).toMatchObject({
        PATH: "/usr/bin",
        HOME: "/state/persona-home/session-1",
        USERPROFILE: "/state/persona-home/session-1",
        XDG_CONFIG_HOME: "/state/persona-home/session-1/.config",
        XDG_STATE_HOME: "/state/persona-home/session-1/state",
        XDG_CACHE_HOME: "/state/persona-home/cache",
        XDG_DATA_HOME: "/home/dev/.local/share",
        MISE_CONFIG_DIR: "/home/dev/cfg/mise",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      });
      expect(environment).not.toHaveProperty("OPENCODE_CONFIG");
      expect(environment).not.toHaveProperty("OPENCODE_CONFIG_DIR");
      expect(JSON.parse(environment.OPENCODE_CONFIG_CONTENT!)).toEqual({
        instructions: ["/state/chat/AGENTS.md"],
        skills: { paths: ["/state/chat/.agents/skills"] },
      });
    }),
  );

  it.effect("keeps a data folder the person moved", () =>
    Effect.gen(function* () {
      const environment = yield* built({ XDG_DATA_HOME: "/elsewhere/data" });
      expect(environment.XDG_DATA_HOME).toBe("/elsewhere/data");
    }),
  );
});

describe("an OpenCode session that asks for its own settings", () => {
  it.effect.each([
    { generation: "1.x", version: "1.19.6\n" },
    { generation: "2.x", version: "opencode v2.5.1\n" },
  ])("starts a $generation server of its own, from the Hub's folder", ({ version }) => {
    const starts: Array<NodeJS.ProcessEnv> = [];
    return Effect.gen(function* () {
      const instance = yield* OpenCodeDriver.create({
        instanceId: ProviderInstanceId.make("opencode-own"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: OpenCodeDriver.defaultConfig(),
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("A local binary must not be probed over HTTP")),
        ),
      );
      const open = (ownSettings: boolean) =>
        instance.orchestrationAdapter
          .openSession({
            threadId: ThreadId.make("a-thread"),
            providerSessionId: ProviderSessionId.make(`session-${ownSettings}`),
            modelSelection: { instanceId: instance.instanceId, model: "opencode/big-pickle" },
            runtimePolicy: {
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: null,
              ownSettings,
            },
          })
          .pipe(Effect.scoped, Effect.flip);
      const fromHub = () =>
        starts.filter((environment) => environment.HOME?.includes("persona-home"));

      yield* open(false);
      expect(fromHub()).toEqual([]);

      yield* open(true);
      yield* open(true);
      const [first, second] = fromHub();
      expect(first!.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
      // Each session has a home to itself, which goes when it ends.
      expect(second!.HOME).not.toBe(first!.HOME);
      expect(yield* (yield* FileSystem.FileSystem).exists(first!.HOME!)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(openCode(version, starts)));
  });
});

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { ownSettingsEnvironment } from "./ownSettings.ts";

describe("OpenCode without the person's settings", () => {
  const built = (environment: NodeJS.ProcessEnv) =>
    Effect.map(Path.Path, (path) =>
      ownSettingsEnvironment({
        environment,
        personHome: "/home/dev",
        home: "/state/persona-home",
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
        HOME: "/state/persona-home",
        USERPROFILE: "/state/persona-home",
        XDG_CONFIG_HOME: "/state/persona-home/.config",
        XDG_STATE_HOME: "/state/persona-home/state",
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

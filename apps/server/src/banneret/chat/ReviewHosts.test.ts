import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ServerSettings from "../../serverSettings.ts";
import { ReviewHosts } from "./ReviewHosts.ts";
import { reviewHostsWithCliConfig } from "./ReviewHosts.testkit.ts";

it.effect("matches login records by tracker, DNS name and exact port", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "review-hosts-" });
    yield* fs.writeFileString(
      `${directory}/hosts.yml`,
      [
        "github.example.test:8443:",
        "  oauth_token: fixture-token",
        "github-user.example.test:",
        "  user: fixture-user",
        "github-blank.example.test:",
        "  oauth_token: '  '",
        "  user: ''",
        "",
      ].join("\n"),
    );
    yield* fs.writeFileString(
      `${directory}/config.yml`,
      [
        "hosts:",
        "  gitlab.example.test:8443:",
        "    user: fixture-user",
        "  gitlab-token.example.test:",
        "    token: fixture-token",
        "  gitlab-protocol.example.test:",
        "    git_protocol: https",
        "",
      ].join("\n"),
    );

    yield* Effect.gen(function* () {
      const configured = yield* ReviewHosts;
      const cases = [
        ["github", "GITHUB.EXAMPLE.TEST:8443", true],
        ["github", "github.example.test", false],
        ["github", "github.example.test:443", false],
        ["github", "github-user.example.test", true],
        ["github", "github-blank.example.test", false],
        ["github", "gitlab.example.test:8443", false],
        ["gitlab", "gitlab.example.test:8443", true],
        ["gitlab", "gitlab.example.test", false],
        ["gitlab", "gitlab-token.example.test", true],
        ["gitlab", "gitlab-protocol.example.test", false],
        ["gitlab", "github.example.test:8443", false],
        ["forgejo", "gitlab.example.test:8443", false],
      ] as const;
      for (const [tracker, host, allowed] of cases) {
        expect(yield* configured({ tracker, host }), `${tracker} ${host}`).toBe(allowed);
      }

      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({
        sourceControlHosts: {
          github: {
            hosts: { "github-user.example.test": { enabled: false } },
            tokens: { "hub-token.example.test": "fixture-token" },
            signIns: { "hub-signin.example.test": "fixture-signin" },
          },
        },
      });
      for (const host of [
        "github-user.example.test",
        "hub-token.example.test",
        "hub-signin.example.test",
      ]) {
        expect(yield* configured({ tracker: "github", host }), host).toBe(false);
      }
    }).pipe(Effect.provide(reviewHostsWithCliConfig(directory)));
  }).pipe(Effect.provide([NodeServices.layer, ServerSettings.layerTest()])),
);

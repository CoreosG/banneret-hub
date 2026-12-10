import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/http";

import { resolveNewestVersion } from "../cli/update.ts";
import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { banneretReleaseService } from "./releaseLookup.ts";
import { makeInstallReleaseBaseUrl } from "./releaseSource.ts";

const MIRROR: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Example Corp",
  limits: {
    updates: { mode: "auto", feedUrl: "https://mirror.example.com/hub/?token=secret" },
  },
};

/** An HTTP client answering from `routes` by URL path, recording every URL asked for. */
function fakeHttp(routes: Readonly<Record<string, () => Response>>) {
  const requested: Array<URL> = [];
  const client = HttpClient.make((request, url) => {
    requested.push(url);
    const respond = routes[url.pathname] ?? (() => new Response("missing", { status: 404 }));
    return Effect.succeed(HttpClientResponse.fromWeb(request, respond()));
  });
  return { client, requested };
}

const lookup = (
  client: HttpClient.HttpClient,
  spec: string,
  options: { policy?: ManagedPolicyDocument; env?: Record<string, string> } = {},
) =>
  banneretReleaseService.pipe(
    Effect.flatMap((service) => service.get({ spec })),
    Effect.provide(ManagedPolicy.layerTest(options.policy)),
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(HostProcess.Environment, options.env ?? {}),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
  );

it.effect("answers the update dialog from the policy's mirror alone", () =>
  Effect.gen(function* () {
    const mirror = fakeHttp({
      "/hub/latest-linux.yml": () => new Response("version: 0.1.1308\n"),
      "/hub/v0.1.1307/SHA256SUMS": () => new Response(""),
    });
    const options = { policy: MIRROR };
    assert.deepStrictEqual(yield* lookup(mirror.client, "latest", options), {
      version: "0.1.1308",
    });
    assert.deepStrictEqual(yield* lookup(mirror.client, "0.1.1307", options), {
      version: "0.1.1307",
    });
    assert.isNull(yield* lookup(mirror.client, "0.1.1306", options));
    assert.deepStrictEqual(
      [...new Set(mirror.requested.map((url) => url.host))],
      ["mirror.example.com"],
    );
  }),
);

it.effect("never names the mirror URL when the mirror fails", () =>
  Effect.gen(function* () {
    const mirror = fakeHttp({
      "/hub/v0.1.1307/SHA256SUMS": () => new Response("no", { status: 500 }),
    });
    for (const spec of ["latest", "0.1.1307"]) {
      const error = yield* Effect.flip(lookup(mirror.client, spec, { policy: MIRROR }));
      assert.include(error.reason, "Example Corp's update mirror");
      assert.notInclude(error.reason, "mirror.example.com");
      assert.notInclude(error.reason, "secret");
    }
  }),
);

const githubReleases = () =>
  Response.json([
    { tag_name: "v0.1.1308", prerelease: true },
    { tag_name: "v0.1.1307", prerelease: false },
  ]);

it.effect("takes a prerelease as latest unless BANNERET_SKIP_PRERELEASES is set", () =>
  Effect.gen(function* () {
    const github = fakeHttp({ "/repos/pingdotgg/t3code/releases": githubReleases });
    const skip = { BANNERET_SKIP_PRERELEASES: "1" };
    assert.deepStrictEqual(yield* lookup(github.client, "latest"), { version: "0.1.1308" });
    assert.deepStrictEqual(yield* lookup(github.client, "latest", { env: skip }), {
      version: "0.1.1307",
    });
    // An exact version installs, prerelease or not.
    assert.deepStrictEqual(yield* lookup(github.client, "0.1.1308", { env: skip }), {
      version: "0.1.1308",
    });
    for (const [env, expected] of [
      [{}, "0.1.1308"],
      [skip, "0.1.1307"],
    ] as const) {
      const version = yield* resolveNewestVersion("stable").pipe(
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(HttpClient.HttpClient, github.client),
      );
      assert.equal(version, expected);
    }
  }),
);

it.layer(NodeServices.layer)("service install's release source", (it) => {
  it.effect("is the policy's mirror only when a download is coming", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bn-install-source-" });
      const policyPath = path.join(baseDir, "policy.json");
      yield* fs.writeFileString(policyPath, JSON.stringify(MIRROR));
      const resolve = makeInstallReleaseBaseUrl({
        baseDir,
        version: "0.1.1308",
        fallback: undefined,
      }).pipe(
        Effect.flatten,
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { T3CODE_DEV_MANAGED_POLICY_PATH: policyPath } }),
          ),
        ),
      );
      assert.equal(yield* resolve, "https://mirror.example.com/hub/?token=secret");

      const { versionDir, sentinelPath } = pinnedRuntimePaths(path, baseDir, "0.1.1308", "linux");
      yield* fs.makeDirectory(versionDir, { recursive: true });
      yield* fs.writeFileString(sentinelPath, "0.1.1308\n");
      assert.isUndefined(yield* resolve.pipe(Effect.provideService(HostProcess.Platform, "linux")));
    }),
  );
});

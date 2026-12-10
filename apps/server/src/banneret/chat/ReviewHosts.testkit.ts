import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { driver as github } from "@t3tools/source-control-github/server/driver";
import { driver as gitlab } from "@t3tools/source-control-gitlab/server/driver";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Digest from "effect/crypto/Digest";
import { HttpClient } from "effect/http";

import * as BuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import { SourceControlDrivers } from "../../sourceControl/builtInDrivers.ts";
import * as ReviewHosts from "./ReviewHosts.ts";

export const reviewHostsWithCliConfig = (directory: string, env: NodeJS.ProcessEnv = {}) =>
  ReviewHosts.layer.pipe(
    Layer.provide(
      Layer.effect(
        SourceControlDrivers,
        Effect.map(
          Effect.forEach([github, gitlab], (driver) => driver.make),
          BuiltInDrivers.fromInstances,
        ),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        TestSourceControlHost.layer({
          process: {
            run: ({ operation }) =>
              operation === "GitHubHttpClient.config"
                ? Effect.succeed(TestSourceControlHost.processOutput(""))
                : Effect.die(`Unexpected tracker CLI operation: ${operation}`),
          },
        }),
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
        Digest.layerWebCrypto,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("Unexpected tracker HTTP request")),
        ),
        Layer.succeed(HostProcess.Environment, {
          ...env,
          GH_CONFIG_DIR: directory,
          GLAB_CONFIG_DIR: directory,
        }),
      ),
    ),
  );

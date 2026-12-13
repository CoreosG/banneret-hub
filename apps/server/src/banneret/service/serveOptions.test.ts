import { FetchHttpClient } from "effect/http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Command } from "effect/cli";
import { expect } from "vite-plus/test";

import { makeCli } from "../../binCli.ts";

it.effect("serve rejects the auto-bootstrap flag", () =>
  Effect.gen(function* () {
    const run = Command.runWith(makeCli(), { version: "0.0.0" });
    const error = yield* run(["serve", "--auto-bootstrap-project-from-cwd"]).pipe(Effect.flip);
    expect(error).toHaveProperty("errors.0.option", "--auto-bootstrap-project-from-cwd");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        FetchHttpClient.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
      ),
    ),
  ),
);

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { BANNERET_RELAY_WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../../config.ts";
import { expect } from "vite-plus/test";
import { personalPoolHandlers } from "./PersonalPool.ts";

it.effect(
  "rejects local Pool controls for a session that the server does not recognize as the person",
  () =>
    Effect.gen(function* () {
      const handlers = personalPoolHandlers(Effect.succeed(false));
      const errors = yield* Effect.all([
        Effect.flip(
          handlers[BANNERET_RELAY_WS_METHODS.personalPoolSettings]({
            kind: "enable",
            workspaceId: null,
            enabled: true,
          }),
        ),
        Effect.flip(
          handlers[BANNERET_RELAY_WS_METHODS.personalPoolSettings]({
            kind: "network",
            allowlist: ["10.0.0.0/8"],
          }),
        ),
        Effect.flip(
          handlers[BANNERET_RELAY_WS_METHODS.personalPoolBooking]({
            kind: "cancel",
            id: "test-booking",
          }),
        ),
      ]);
      for (const error of errors) expect(error.message).toMatch(/confirmed Hub session/);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "personal-pool-test-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);

it.effect("refuses to remove a local personal host from a company workspace", () =>
  Effect.gen(function* () {
    const settings = personalPoolHandlers(Effect.succeed(true))[
      BANNERET_RELAY_WS_METHODS.personalPoolSettings
    ];
    expect(
      yield* Effect.flip(settings({ kind: "enable", workspaceId: "company", enabled: false })),
    ).toMatchObject({ code: "workspace_mismatch" });
  }),
);

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BanneretEnrolment, poolResources } from "./Enrolment.ts";
import { RelayCallError } from "./RelayClient.ts";

const relayFailing = (error: RelayCallError) =>
  Layer.mock(BanneretEnrolment)({
    relay: () => Effect.succeed({ signedGet: () => Effect.fail(error) } as never),
  });

const message = (error: RelayCallError) =>
  poolResources({ relayOrigin: "https://relay.test" }).pipe(
    Effect.flip,
    Effect.map((failure) => failure.message),
    Effect.provide(relayFailing(error)),
  );

it.effect("passes on the relay's own reason for refusing Pool", () =>
  Effect.gen(function* () {
    expect(
      yield* message(
        new RelayCallError({
          status: 403,
          code: "feature_unavailable",
          message: "This feature is off in this workspace.",
          retryable: false,
          relayExplained: true,
        }),
      ),
    ).toBe("This feature is off in this workspace.");
  }),
);

it.effect("says when the relay's Pool reply does not match this Hub", () =>
  Effect.gen(function* () {
    expect(
      yield* message(
        new RelayCallError({
          status: 200,
          code: "bad_response",
          message: "The relay's answer did not match relay v1.",
          retryable: true,
        }),
      ),
    ).toBe("The relay's answer did not match relay v1.");
  }),
);

it.effect("keeps other failures general", () =>
  Effect.gen(function* () {
    expect(
      yield* message(
        new RelayCallError({
          status: 0,
          code: "network",
          message: "socket hang up",
          retryable: true,
        }),
      ),
    ).toBe("Pool resources are unavailable.");
  }),
);

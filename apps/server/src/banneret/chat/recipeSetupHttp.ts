import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpServerRequest } from "effect/http";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { layerAuthenticatedAuth } from "../../auth/http.ts";
import { protectSetupHttp } from "./recipeSetupPrivacy.ts";

/** Check the principal authenticated by upstream, including its proof-of-possession checks. */
export const layer = Layer.effect(
  EnvironmentAuthenticatedAuth,
  Effect.gen(function* () {
    const upstream = yield* EnvironmentAuthenticatedAuth;
    const protect = yield* protectSetupHttp(yield* EnvironmentAuth);
    return (handler, options) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* upstream(
          Effect.flatMap(EnvironmentAuthenticatedPrincipal, (principal) =>
            protect(request, principal)(handler),
          ),
          options,
        );
      });
  }),
).pipe(Layer.provide(layerAuthenticatedAuth));

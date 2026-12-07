import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  PEER_LINK_THREAD_STREAM_ROUTE,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { layerAuthenticatedAuth } from "../../auth/http.ts";
import { isRecipeSetupThread, protectSetupHttp, setupRequestUrl } from "./recipeSetupPrivacy.ts";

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

const peerRoutes: ReadonlySet<string> = new Set([
  PEER_LINK_THREAD_STREAM_ROUTE,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
]);

export function isPrivateSetupPeerRequest(requestUrl: string) {
  const { pathname, searchParams } = setupRequestUrl(requestUrl);
  try {
    const route = decodeURI(pathname)
      .replace(/\/{2,}/g, "/")
      .replace(/\/$/, "");
    return peerRoutes.has(route) && isRecipeSetupThread(searchParams.get("thread") ?? "");
  } catch {
    return false;
  }
}

export const peerPrivacy = HttpRouter.middleware(
  (handler) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (isPrivateSetupPeerRequest(request.url)) {
        return HttpServerResponse.jsonUnsafe(
          { error: "thread_not_found" },
          {
            status: 404,
            headers: { "cache-control": "no-store" },
          },
        );
      }
      return yield* handler;
    }),
  { global: true },
);

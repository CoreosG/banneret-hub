import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import type { ForgeRequest } from "../metrics/core/forge.ts";

type Reply = (request: {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}) => Promise<unknown>;

export type ForgeReplyOptions = { readonly reply?: Reply };

export const withForgeReply = <E, R>(
  { reply }: ForgeReplyOptions,
  requests: ForgeRequest[],
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  reply === undefined
    ? app
    : Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "https://127.0.0.1");
        const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
        const custom = yield* Effect.promise(() =>
          reply({ method: request.method, path: url.pathname, body }),
        );
        if (custom === undefined) return yield* app;
        const response = HttpServerResponse.jsonUnsafe(custom);
        requests.push({
          at: yield* Clock.currentTimeMillis,
          method: request.method,
          path: url.pathname + url.search,
          operation: undefined,
          status: response.status,
        });
        return response;
      });

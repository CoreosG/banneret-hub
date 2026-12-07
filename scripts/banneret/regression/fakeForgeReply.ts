import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ForgeRequest } from "../../metrics/core/forge.ts";

export type ForgeReply = (request: {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}) => Promise<unknown>;

export class FakeForgeReply extends Context.Reference<ForgeReply | undefined>(
  "banneret/regression/FakeForgeReply",
  { defaultValue: () => undefined },
) {}

export const serveFakeForgeEffect = <E, R>(
  requests: ForgeRequest[],
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  FakeForgeReply.pipe(
    Effect.flatMap((reply) => {
      const handler =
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
            }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 500 })));
      return HttpServer.serveEffect(Effect.interruptible(handler));
    }),
  );

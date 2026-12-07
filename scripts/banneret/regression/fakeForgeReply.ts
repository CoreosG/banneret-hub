import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

export type ForgeReply = (request: {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}) => Promise<unknown>;

export class FakeForgeReply extends Context.Reference<ForgeReply | undefined>(
  "banneret/regression/FakeForgeReply",
  { defaultValue: () => undefined },
) {}

export const makeFakeForgeReply = Effect.map(
  FakeForgeReply,
  (reply) => (request: HttpServerRequest.HttpServerRequest, path: string) =>
    reply
      ? Effect.flatMap(request.json.pipe(Effect.orElseSucceed(() => undefined)), (body) =>
          Effect.promise(() => reply({ method: request.method, path, body })),
        )
      : Effect.succeed(undefined),
);

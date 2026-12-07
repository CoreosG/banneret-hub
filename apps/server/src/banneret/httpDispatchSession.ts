import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http";
import type { AuthenticatedSession, EnvironmentAuth } from "../auth/EnvironmentAuth.ts";

export const HttpDispatchSession = Context.Reference<
  | {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly session: AuthenticatedSession;
    }
  | undefined
>("banneret/HttpDispatchSession", { defaultValue: () => undefined });

// Reuse the already checked DPoP proof inside the admitted request only.
export const authenticatedHttpRequest = (
  request: HttpServerRequest.HttpServerRequest,
  authenticate: EnvironmentAuth["Service"]["authenticateHttpRequest"],
) =>
  Effect.flatMap(HttpDispatchSession, (cached) =>
    cached?.request === request ? Effect.succeed(cached.session) : authenticate(request),
  );

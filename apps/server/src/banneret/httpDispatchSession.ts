import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http";
import type { AuthenticatedSession, EnvironmentAuth } from "../auth/EnvironmentAuth.ts";

export const HttpDispatchSession = Context.Reference<
  | {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly session: AuthenticatedSession;
      readonly transport: "http" | "media";
    }
  | undefined
>("banneret/HttpDispatchSession", { defaultValue: () => undefined });

// Reuse an already consumed DPoP proof or media ticket only inside the admitted request.
export const reuseAuthenticatedRequest = (
  request: HttpServerRequest.HttpServerRequest,
  transport: "http" | "media",
  authenticate: EnvironmentAuth["Service"]["authenticateHttpRequest"],
) =>
  Effect.flatMap(HttpDispatchSession, (cached) =>
    cached?.request === request && cached.transport === transport
      ? Effect.succeed(cached.session)
      : authenticate(request),
  );

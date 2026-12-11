import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "../auth/http.ts";
import {
  EnvironmentAuth,
  isServerAuthCredentialError,
  serverAuthCredentialReason,
  serverAuthDpopFailureReason,
  type ServerAuthCredentialError,
  type ServerAuthInternalError,
} from "../auth/EnvironmentAuth.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { requestUrl } from "../requestUrl.ts";
import { HttpDispatchSession, reuseAuthenticatedRequest } from "./httpDispatchSession.ts";
import { deviceRevocationRoute } from "./deviceRevocationHttp.ts";
import { ownerConfirmationsRoute } from "./ownerConfirmations.ts";
import { linkedAgentActivityRoute } from "./linkedAgentActivity.ts";
import { linkedRestartImpactRoute, restartImpactRoute } from "./linkedRestartImpact.ts";
import { linkedDefaultMainRoute } from "./defaultRoles.ts";
import { OwnerGossip } from "./ownerDecisionGossip.ts";
import { admitPeerPairing, peerPairingApprovalRoute } from "./peerPairingDispatch.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { dispatchKind, dispatchUsesPayload, knownDispatch } from "./sensitiveActions.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "./deviceConfirmationRefusal.ts";

const forbidden = HttpServerResponse.jsonUnsafe(
  { message: "Only a confirmed device can perform this action." },
  { status: 403 },
);
const bodyLimit = HttpIncomingMessage.MaxBodySize;
const snapshots = /^\/api\/device-hub\/vendor\/serve-(?:sim|emu)\/api\/screenshot$/;

const isDeviceSnapshot = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "GET" &&
  request.headers.upgrade === undefined &&
  Option.exists(requestUrl(request), ({ pathname }) => snapshots.test(pathname));

export const HttpDispatchRoutes = Context.Reference<(route: string) => void>(
  "banneret/HttpDispatchRoutes",
  { defaultValue: () => () => {} },
);

const authenticationFailure = (
  error: ServerAuthCredentialError | ServerAuthInternalError,
  request: HttpServerRequest.HttpServerRequest,
) => {
  if (!isServerAuthCredentialError(error)) {
    return failEnvironmentInternal("internal_error", error).pipe(
      Effect.flip,
      Effect.flatMap(HttpServerRespondable.toResponse),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 500 })),
    );
  }
  return failEnvironmentAuthInvalid(
    serverAuthCredentialReason(error),
    serverAuthDpopFailureReason(error),
  ).pipe(
    Effect.flip,
    Effect.flatMap(HttpServerRespondable.toResponse),
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 401 })),
    Effect.map((response) =>
      /^DPoP /i.test(request.headers.authorization ?? "")
        ? HttpServerResponse.setHeader(response, "www-authenticate", "DPoP")
        : response,
    ),
  );
};

const requestAuth = Layer.effect(
  EnvironmentAuth,
  Effect.map(EnvironmentAuth, (auth) => ({
    ...auth,
    authenticateHttpRequest: (request) =>
      reuseAuthenticatedRequest(request, "http", auth.authenticateHttpRequest),
    authenticateWebSocketUpgrade: (request, use) =>
      use === "media"
        ? reuseAuthenticatedRequest(request, use, (req) =>
            auth.authenticateWebSocketUpgrade(req, use),
          )
        : auth.authenticateWebSocketUpgrade(request, use),
  })),
);

const dispatchRouter = Layer.effect(
  HttpRouter.HttpRouter,
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* EnvironmentAuth;
    const registered = yield* HttpDispatchRoutes;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const unconfirmed = HttpServerResponse.jsonUnsafe(
      deviceConfirmationRefusal(yield* localMachineLabel),
      { status: 403 },
    );
    const personServices =
      yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();

    const protect = <E, R>(route: HttpRouter.Route<E, R>): HttpRouter.Route<E, R> => {
      const name = `${route.method} ${route.path}`;
      if (!knownDispatch("http", name))
        throw new Error(`Missing HTTP dispatch classification: ${name}`);
      registered(name);
      const initialKind = dispatchKind("http", name, undefined);
      const readsBody = dispatchUsesPayload("http", name) || initialKind === "proof";
      if (
        !readsBody &&
        (initialKind === "read" || initialKind === "safe" || initialKind === "request")
      )
        return route;
      return {
        ...route,
        handler: Effect.gen(function* () {
          const request = Option.getOrUndefined(
            yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest),
          );
          if (!request) return forbidden;
          const body = readsBody
            ? yield* request.json.pipe(
                Effect.provideService(bodyLimit, ByteSize.mebibytes(1)),
                Effect.option,
              )
            : Option.none();
          if (readsBody && Option.isNone(body))
            return HttpServerResponse.text("Invalid request body", { status: 400 });
          const payload = Option.getOrUndefined(body);
          const kind = readsBody ? dispatchKind("http", name, payload) : initialKind;
          if (kind === "read" || kind === "safe") return yield* route.handler;
          if (kind === "media-person" && isDeviceSnapshot(request)) return yield* route.handler;
          if (kind === "proof")
            return (yield* admitPeerPairing(here, auth, request, payload))
              ? yield* route.handler
              : forbidden;
          const transport = kind === "media-person" ? "media" : "http";
          const result = yield* (
            transport === "media"
              ? auth.authenticateWebSocketUpgrade(request, transport)
              : auth.authenticateHttpRequest(request)
          ).pipe(Effect.result);
          if (result._tag === "Failure")
            return yield* authenticationFailure(result.failure, request);
          const session = result.success;
          if (
            (yield* resolveWorkspacePolicy("deviceConfirmation", {
              environmentId: here,
              sessionId: session.sessionId,
            })) &&
            !(yield* isVerifiedPersonSession(session, auth).pipe(
              Effect.provideContext(personServices),
            ))
          )
            return unconfirmed;
          return yield* route.handler.pipe(
            Effect.provideService(EnvironmentAuth, auth),
            Effect.provideService(HttpDispatchSession, { request, session, transport }),
          );
        }),
      };
    };

    const decorate = (prefix: string): HttpRouter.HttpRouter => ({
      ...router,
      prefixed: (path) => decorate(HttpRouter.prefixPath(path, prefix)),
      add: (method, path, handler, options) =>
        decorate(prefix).addAll([HttpRouter.route(method, path, handler, options)]),
      addAll: (routes) =>
        router.addAll(
          // Each wrapper keeps its route's existing error and service types.
          routes.map((route) =>
            protect(prefix ? HttpRouter.prefixRoute(route, prefix) : route),
          ) as unknown as typeof routes,
        ),
    });
    return decorate("");
  }),
);

export const httpDispatchLayer = Layer.mergeAll(
  peerPairingApprovalRoute,
  ownerConfirmationsRoute,
  linkedAgentActivityRoute,
  linkedDefaultMainRoute,
  linkedRestartImpactRoute,
  restartImpactRoute,
  deviceRevocationRoute,
).pipe(
  Layer.provideMerge(dispatchRouter),
  Layer.provideMerge(requestAuth),
  Layer.provideMerge(OwnerGossip.layer),
);

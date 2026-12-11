// Banneret Hub: the device rule over the signed-in HTTP API. Closed by default, as the WebSocket
// table is: a route not named here refuses a device nobody has confirmed.
import * as Effect from "effect/Effect";
import { HttpServerResponse } from "effect/http";

import { deviceGateClosed, UnconfirmedCaller, withheldFromDevice } from "./deviceGate.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "./deviceConfirmationRefusal.ts";

/**
 * Routes that carry nothing a workspace owns: signing in, T3 Connect and voice. A project change is
 * here because the sensitive-action check already judges it by its project.
 */
const open = /^\/api\/(?:auth|connect|voice)(?:\/|$)|^\/api\/projects\/mutate$/;
/** Lists that drop company rows themselves. */
export const deviceFilteredRoutes: ReadonlySet<string> = new Set([
  "/api/orchestration/shell",
  "/api/projects",
]);
const threadRoute = /^\/api\/orchestration\/threads\/([^/]+)/;

const deviceHttpRoute = (
  url: string,
): "open" | "filtered" | "closed" | { readonly threadId: string } => {
  // A leading double slash is still a path to the HTTP router, not an authority.
  const { pathname } = new URL(
    url.startsWith("/") ? "http://localhost" + url : url,
    "http://localhost",
  );
  if (open.test(pathname)) return "open";
  if (deviceFilteredRoutes.has(pathname)) return "filtered";
  const thread = threadRoute.exec(pathname)?.[1];
  if (thread === undefined) return "closed";
  try {
    return { threadId: decodeURIComponent(thread) };
  } catch {
    return "closed";
  }
};

export function withDeviceHttpGate<E, R>(
  request: { readonly url: string },
  unconfirmed: Effect.Effect<boolean>,
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  const route = deviceHttpRoute(request.url);
  const served = Effect.provideService(effect, UnconfirmedCaller, unconfirmed);
  if (route === "open" || route === "filtered") return served;
  const held = route === "closed" ? deviceGateClosed : withheldFromDevice(route);
  return Effect.flatMap(Effect.provideService(held, UnconfirmedCaller, unconfirmed), (refuse) =>
    refuse
      ? Effect.map(localMachineLabel, (machine) =>
          HttpServerResponse.jsonUnsafe(deviceConfirmationRefusal(machine), { status: 403 }),
        )
      : served,
  );
}

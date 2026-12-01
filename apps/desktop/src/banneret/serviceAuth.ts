// Banneret Hub: upstream's sign-in to the local server, for a server the app attached to.
// `main.ts` uses this layer in upstream's place.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import { withServiceSignIn } from "./serviceAttach.ts";

export const layer = Layer.effect(
  DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth,
  Effect.flatMap(DesktopLocalEnvironmentAuth.make, withServiceSignIn),
);

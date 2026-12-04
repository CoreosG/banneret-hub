import * as Effect from "effect/Effect";
import { banneretLocalHosts } from "./banneretLocalHosts.ts";
import * as BanneretTracker from "./banneretTracker.ts";

export const banneretCapabilities = {
  banneretTracker: BanneretTracker.make,
  banneretLocalHosts: Effect.succeed(banneretLocalHosts),
};

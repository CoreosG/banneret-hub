import * as Effect from "effect/Effect";
import { banneretLocalHosts } from "./banneretLocalHosts.ts";
import * as BanneretCommentEdits from "./banneretCommentEdits.ts";

export const banneretCapabilities = {
  banneretTracker: Effect.map(BanneretCommentEdits.make, (commentEdits) => ({ commentEdits })),
  banneretLocalHosts: Effect.succeed(banneretLocalHosts),
};

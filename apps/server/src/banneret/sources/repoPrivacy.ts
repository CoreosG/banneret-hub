// Banneret Hub: the "repository is private" check a company's repository access plugin can offer.
import * as Effect from "effect/Effect";

import { companySources, readSavedOwnership } from "./ownership.ts";
import { openSource } from "./sourceClient.ts";

/**
 * Whether the plugin that owns repository access says this Git remote is private. Null when there is
 * no such plugin, it does not offer the check, or it cannot be asked.
 */
export const remoteIsPrivate = Effect.fn("BanneretSources.remoteIsPrivate")(
  function* (relayOrigin: string, url: string) {
    const saved = yield* readSavedOwnership(relayOrigin);
    const source = saved && companySources(saved).find(({ owns }) => owns.includes("repoAccess"));
    if (!source) return null;
    const session = yield* openSource(relayOrigin, source);
    if (!session.offers("repoaccess_is_private")) return null;
    const reply = yield* session.call("repoaccess_is_private", {
      // A user name in an HTTPS address can be a token.
      url: url.replace(/^(https:\/\/)[^/@]*@/i, "$1"),
    });
    const answer = (reply as { private?: unknown }).private;
    return typeof answer === "boolean" ? answer : null;
  },
  Effect.orElseSucceed(() => null),
);

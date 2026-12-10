// Banneret Hub: keeps a company's shared machine on the pool warnings its company sets. Only such a
// machine has a pool host ID; a person's own machine never asks and keeps the built-in levels.
import type { PoolResources, WarningPolicy } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import { BanneretEnrolment, configuredPoolHostId, poolResources } from "../relay/Enrolment.ts";
import { CompanyThresholds } from "./CompanyThresholds.ts";

/** The warnings a company pool sets for this shared machine, or null. */
const warningsForHost = (hostId: string, pool: PoolResources): WarningPolicy | null =>
  pool.hosts.find((host) => host.hostId === hostId && host.kind !== "personal")?.policy?.warnings ??
  null;

const refresh = Effect.fn("BanneretResources.refreshCompanyThresholds")(function* (hostId: string) {
  const joined = yield* (yield* BanneretEnrolment).list;
  let unread = false;
  let found: WarningPolicy | null = null;
  for (const { relayOrigin, state } of joined) {
    // A join still pairing, or revoked, has no pool to read.
    if (state !== "configured") continue;
    const pool = yield* Effect.option(poolResources({ relayOrigin }));
    if (Option.isNone(pool)) unread = true;
    else found ??= warningsForHost(hostId, pool.value);
  }
  // A relay that cannot be read must not flip the machine back to the built-in levels.
  if (found !== null || !unread) yield* Ref.set(yield* CompanyThresholds, found);
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const hostId = configuredPoolHostId();
    if (hostId === undefined) return;
    yield* refresh(hostId).pipe(
      Effect.catchCause((cause) => Effect.logDebug("Company load thresholds not read", cause)),
      Effect.repeat(Schedule.spaced("5 minutes")),
      Effect.forkScoped,
    );
  }),
);

import { PersonDeviceError, type AuthClientSession, type AuthSessionId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { desktopPairingDuplicates } from "./desktopPairingDuplicates.ts";
import {
  isConfirmableDevice,
  pairingActivity,
  pairingInactivityCutoff,
  type PairingCleanup,
} from "./pairingActivity.ts";
import {
  auditPairingRemoval,
  openDeviceChallenge,
  updatePersonDevices,
} from "./personDeviceStore.ts";

export type CleanupMode = "stale" | "duplicates" | "expiry";

export function removablePairings(
  rows: ReadonlyArray<AuthClientSession>,
  confirmed: ReadonlySet<string>,
  mode: CleanupMode,
  now: number,
  current?: AuthSessionId,
  challenge?: string,
) {
  const duplicates = new Set(
    mode === "expiry" ? [] : desktopPairingDuplicates(rows, confirmed, current, challenge),
  );
  return rows.flatMap((row) => {
    if (duplicates.has(row)) return [{ row, cutoff: now }];
    const cutoff = pairingInactivityCutoff(now);
    if (
      mode === "duplicates" ||
      row.sessionId === current ||
      row.sessionId === challenge ||
      row.connected ||
      !isConfirmableDevice(row) ||
      confirmed.has(row.sessionId) ||
      pairingActivity(row) > cutoff
    )
      return [];
    return [{ row, cutoff }];
  });
}

export const removeUnusedPairings = Effect.fn("BanneretPersonDevices.removeUnused")(function* (
  auth: PairingCleanup,
  mode: CleanupMode,
  authorize: (rows: ReadonlyArray<AuthClientSession>, confirmed: ReadonlySet<string>) => boolean,
  current?: AuthSessionId,
  reviewed?: ReadonlySet<AuthSessionId>,
) {
  return yield* updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* auth.listActive();
      const confirmed = new Set(state.confirmed);
      if (!authorize(rows, confirmed))
        return yield* new PersonDeviceError({
          code: "not_person",
          message: "Only a confirmed device can remove unused pairings.",
        });
      const now = yield* Clock.currentTimeMillis;
      let removed = 0;
      for (const { row, cutoff } of removablePairings(
        rows,
        confirmed,
        mode,
        now,
        current,
        openDeviceChallenge(state.first, now)?.sessionId,
      )) {
        if (reviewed && !reviewed.has(row.sessionId)) continue;
        if (yield* auth.revokeInactive(row.sessionId, cutoff, pairingActivity(row))) {
          yield* auditPairingRemoval(
            row.sessionId,
            now,
            current === undefined && mode === "expiry" ? "expiry" : "manual",
          );
          removed++;
        }
      }
      return { value: removed };
    }),
  );
});

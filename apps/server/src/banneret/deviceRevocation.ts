import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import { PersonDeviceError, type AuthSessionId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import {
  confirmationIdentities,
  exactPairingIdentity,
  recordLocalDecision,
  signShellWithdrawal,
} from "./ownerConfirmationState.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { deviceFingerprint, terminalDevices } from "./firstDevice.ts";
import { pairingLifecycleOf } from "./pairingActivity.ts";
import {
  openDeviceChallenge,
  readPersonDevices,
  updatePersonDevices,
} from "./personDeviceStore.ts";
import { countsAsPerson } from "./personSession.ts";
import { removablePairings, removeUnusedPairings } from "./unusedPairings.ts";

export type RevocationTarget =
  | { readonly kind: "stale" }
  | { readonly kind: "device"; readonly fingerprint: string };
const refusal = (message: string) => new PersonDeviceError({ code: "unavailable", message });

export const reviewDeviceRevocation = Effect.fn("BanneretPersonDevices.reviewRevocation")(
  function* (target: RevocationTarget) {
    const sessions = yield* SessionStore;
    if (target.kind === "stale") {
      if (!(yield* resolveWorkspacePolicy("deviceConfirmation"))) return [];
      const state = yield* readPersonDevices;
      if (!state) return yield* refusal("Could not load device confirmation state.");
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sessions.listActive();
      return removablePairings(
        rows,
        new Set(state.confirmed),
        "stale",
        now,
        undefined,
        openDeviceChallenge(state.first, now)?.sessionId,
      ).map(({ row }) => row);
    }
    const candidates = yield* terminalDevices(sessions.listActive());
    const matches = candidates.filter(
      ({ row }) => deviceFingerprint(row.sessionId) === target.fingerprint,
    );
    const [match] = matches;
    if (!match || matches.length !== 1)
      return yield* refusal("No unique paired device matches that ID. Run banneret device list.");
    return [match.row];
  },
);

export const applyDeviceRevocation = Effect.fn("BanneretPersonDevices.applyRevocation")(function* (
  target: RevocationTarget,
  reviewed: ReadonlyArray<AuthSessionId>,
) {
  const sessions = yield* SessionStore;
  if (target.kind === "stale") {
    if (!(yield* resolveWorkspacePolicy("deviceConfirmation"))) return 0;
    const lifecycle = pairingLifecycleOf(sessions);
    if (!lifecycle) return yield* refusal("Could not load paired devices.");
    return yield* removeUnusedPairings(
      lifecycle,
      "stale",
      () => true,
      undefined,
      new Set(reviewed),
    );
  }
  const [id] = reviewed;
  if (!id || reviewed.length !== 1 || deviceFingerprint(id) !== target.fingerprint)
    return yield* refusal("The reviewed pairing does not match that ID.");
  const auth = yield* EnvironmentAuth;
  if (!(yield* resolveWorkspacePolicy("deviceConfirmation", { sessionId: id })))
    return (yield* auth.revokeClient(id)) ? 1 : 0;
  return yield* updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* sessions.listActive();
      const row = rows.find((entry) => entry.sessionId === id);
      if (!row) return { value: 0 };
      const confirmed = new Set(state.confirmed);
      const key = Option.getOrUndefined(yield* sessions.proofKeyThumbprintOf(id));
      const counting = rows.filter((entry) => countsAsPerson(entry, confirmed));
      const affected =
        key === undefined
          ? counting.filter((entry) => entry === row)
          : yield* Effect.filter(counting, (entry) =>
              sessions
                .proofKeyThumbprintOf(entry.sessionId)
                .pipe(Effect.map((value) => Option.contains(value, key))),
            );
      if (affected.length > 0 && affected.length === counting.length)
        return yield* refusal("Confirm another device before revoking the last confirmed device.");
      const identity =
        (yield* confirmationIdentities()).find((entry) => entry.sessionId === id)?.identity ??
        exactPairingIdentity(id);
      const revoke = auth.revokeClient(id).pipe(Effect.asVoid);
      const withdrawal = state.denied?.includes(identity)
        ? undefined
        : yield* signShellWithdrawal(identity);
      const denied = new Set(state.denied);
      denied.add(identity);
      const removed = new Set<string>(affected.map((entry) => entry.sessionId));
      removed.add(id);
      return {
        next: {
          ...state,
          ...(withdrawal && { ownerDecisions: recordLocalDecision(state, identity, withdrawal) }),
          denied: [...denied],
          confirmed: state.confirmed.filter((sessionId) => !removed.has(sessionId)),
        },
        value: 1,
        afterCommit: revoke,
      };
    }),
  );
});

import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
// @effect-diagnostics nodeBuiltinImport:off - generates the local confirmation challenge.
import * as NodeCrypto from "node:crypto";
import { AuthAccessReadScope, type AuthClientSession } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FIRST_DEVICE_MAX_ATTEMPTS,
  openDeviceChallenge,
  updatePersonDevices,
  type FirstDeviceChallenge,
} from "./personDeviceStore.ts";
import {
  confirmationIdentities,
  exactPairingIdentity,
  withdrawnPairing,
} from "./ownerConfirmationState.ts";
import { countsAsPerson, isConfirmableDevice } from "./personSession.ts";

const FIRST_DEVICE_WINDOW_MS = 5 * 60 * 1000;

export function deviceConfirmationTimeLeft(expiresAt: number, now: number) {
  const minutes = Math.max(0, Math.ceil((expiresAt - now) / 60_000));
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"} remaining`;
}

type Sessions<E, R> = Effect.Effect<ReadonlyArray<AuthClientSession>, E, R>;

class FirstDeviceRefusal extends Schema.TaggedError<FirstDeviceRefusal>()("FirstDeviceRefusal", {
  message: Schema.String,
}) {}

const refuses = (message: string) => Effect.fail(new FirstDeviceRefusal({ message }));

export const deviceFingerprint = (sessionId: string) =>
  NodeCrypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 10);

const eligible = (row: AuthClientSession) =>
  isConfirmableDevice(row) && (row.permissions ?? row.scopes).includes(AuthAccessReadScope);

export const terminalDevices = Effect.fn("Banneret.terminalDevices")(function* <E, R>(
  sessions: Sessions<E, R>,
) {
  if (!(yield* resolveWorkspacePolicy("deviceConfirmation")))
    return (yield* sessions).filter(eligible).map((row) => ({ row, counts: true }));
  return yield* updatePersonDevices((state) =>
    Effect.map(sessions, (rows) => {
      const confirmed = new Set(state.confirmed);
      return {
        value: rows.flatMap((row) => {
          const counts = countsAsPerson(row, confirmed);
          return counts || eligible(row) ? [{ row, counts }] : [];
        }),
      };
    }),
  );
});

export const firstDeviceCandidates = <E, R>(sessions: Sessions<E, R>) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* sessions;
      const confirmed = new Set(state.confirmed);
      if (rows.some((row) => countsAsPerson(row, confirmed)))
        return yield* refuses("A device already counts. Confirm other devices in Settings.");
      return { value: rows.filter(eligible) };
    }),
  );

const beginDeviceConfirmation = <E, R>(
  sessions: Sessions<E, R>,
  target: string,
  mode: "first" | "additional",
) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* sessions;
      const confirmed = new Set(state.confirmed);
      if (mode === "first" && rows.some((row) => countsAsPerson(row, confirmed)))
        return yield* refuses("A device already counts. Confirm other devices in Settings.");
      const matches = rows.filter(
        (row) =>
          eligible(row) &&
          (mode === "first" ? row.sessionId : deviceFingerprint(row.sessionId)) === target,
      );
      const [pairing] = matches;
      if (!pairing || matches.length !== 1)
        return yield* refuses("The selected device is no longer paired or its ID is ambiguous.");
      if (countsAsPerson(pairing, confirmed))
        return yield* refuses("That device is already confirmed.");
      const now = yield* Clock.currentTimeMillis;
      const fingerprint = deviceFingerprint(pairing.sessionId);
      const open = openDeviceChallenge(state.first, now);
      if (open) {
        const remaining = deviceConfirmationTimeLeft(open.expiresAt, now);
        if (open.sessionId !== pairing.sessionId)
          return yield* refuses(
            `A confirmation is already open for another device (${remaining}).`,
          );
        if (open.failures >= FIRST_DEVICE_MAX_ATTEMPTS)
          return yield* refuses(`Too many incorrect codes (${remaining}).`);
        return {
          ...(mode === "additional" && !open.additional
            ? { next: { ...state, first: { ...open, additional: true as const } } }
            : {}),
          value: { id: open.id, expiresAt: open.expiresAt, fingerprint },
        };
      }
      const first: FirstDeviceChallenge = {
        kind: "pending",
        id: NodeCrypto.randomUUID(),
        sessionId: pairing.sessionId,
        code: NodeCrypto.randomInt(1_000_000).toString().padStart(6, "0"),
        expiresAt: now + FIRST_DEVICE_WINDOW_MS,
        failures: 0,
        ...(mode === "additional" ? { additional: true } : {}),
      };
      return {
        next: { ...state, first },
        value: {
          id: first.id,
          expiresAt: first.expiresAt,
          fingerprint,
        },
      };
    }),
  );

export const beginFirstDevice = <E, R>(sessions: Sessions<E, R>, target: string) =>
  beginDeviceConfirmation(sessions, target, "first");

export const beginAdditionalDevice = <E, R>(sessions: Sessions<E, R>, fingerprint: string) =>
  beginDeviceConfirmation(sessions, fingerprint, "additional");

type Result = "confirmed" | "wrong" | "locked";

export const submitFirstDevice = <E, R>(sessions: Sessions<E, R>, id: string, code: string) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const first = state.first;
      const now = yield* Clock.currentTimeMillis;
      if (first?.kind !== "pending" || first.id !== id || first.expiresAt <= now)
        return yield* refuses("The confirmation expired or was already used.");
      if (first.failures >= FIRST_DEVICE_MAX_ATTEMPTS) return { value: "locked" as Result };
      const rows = yield* sessions;
      const confirmed = new Set(state.confirmed);
      if (!first.additional && rows.some((row) => countsAsPerson(row, confirmed)))
        return yield* refuses("A device already counts. Confirm other devices in Settings.");
      if (!rows.some((row) => row.sessionId === first.sessionId && eligible(row)))
        return yield* refuses("The selected device is no longer paired.");
      if (
        !/^\d{6}$/.test(code) ||
        !NodeCrypto.timingSafeEqual(Buffer.from(code), Buffer.from(first.code))
      ) {
        const failures = first.failures + 1;
        return {
          next: { ...state, first: { ...first, failures } },
          value: (failures >= FIRST_DEVICE_MAX_ATTEMPTS ? "locked" : "wrong") as Result,
        };
      }
      confirmed.add(first.sessionId);
      const identities = yield* confirmationIdentities();
      const identity = identities.find((row) => row.sessionId === first.sessionId)?.identity;
      if (
        state.denied?.includes(exactPairingIdentity(first.sessionId)) ||
        (identity && state.denied?.includes(identity))
      )
        return yield* withdrawnPairing();
      return {
        next: {
          ...state,
          confirmed: [...confirmed],

          first: {
            kind: "confirmed" as const,
            at: now,
            fingerprint: deviceFingerprint(first.sessionId),
          },
        },
        value: "confirmed" as Result,
      };
    }),
  );

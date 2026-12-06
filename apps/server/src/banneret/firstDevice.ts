// @effect-diagnostics nodeBuiltinImport:off - generates the local confirmation challenge.
import * as NodeCrypto from "node:crypto";
import { AuthAccessReadScope, type AuthClientSession } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FIRST_DEVICE_MAX_ATTEMPTS,
  updatePersonDevices,
  type FirstDeviceChallenge,
} from "./personDeviceStore.ts";
import { countsAsPerson, isConfirmableDevice } from "./personSession.ts";

const FIRST_DEVICE_WINDOW_MS = 5 * 60 * 1000;

type Sessions<E, R> = Effect.Effect<ReadonlyArray<AuthClientSession>, E, R>;

class FirstDeviceRefusal extends Schema.TaggedError<FirstDeviceRefusal>()(
  "FirstDeviceRefusal",
  { message: Schema.String },
) {}

const refuses = (message: string) => Effect.fail(new FirstDeviceRefusal({ message }));

export const deviceFingerprint = (sessionId: string) =>
  NodeCrypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 10);

const eligible = (row: AuthClientSession) =>
  isConfirmableDevice(row) && (row.permissions ?? row.scopes).includes(AuthAccessReadScope);

export const firstDeviceCandidates = <E, R>(sessions: Sessions<E, R>) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* sessions;
      if (
        state.first?.kind === "confirmed" ||
        rows.some((row) => countsAsPerson(row, new Set(state.confirmed)))
      )
        return yield* refuses("A device already counts. Confirm other devices in Settings.");
      const now = yield* Clock.currentTimeMillis;
      if (state.first?.kind === "pending" && state.first.expiresAt > now)
        return yield* refuses(
          "A first-device confirmation is already open. Wait for it to expire.",
        );
      return { value: rows.filter(eligible) };
    }),
  );

export const beginFirstDevice = <E, R>(sessions: Sessions<E, R>, target: string) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* sessions;
      const confirmed = new Set(state.confirmed);
      if (state.first?.kind === "confirmed" || rows.some((row) => countsAsPerson(row, confirmed)))
        return yield* refuses("A device already counts. Confirm other devices in Settings.");
      const now = yield* Clock.currentTimeMillis;
      if (state.first?.kind === "pending" && state.first.expiresAt > now)
        return yield* refuses(
          "A first-device confirmation is already open. Wait for it to expire.",
        );
      if (!rows.some((row) => row.sessionId === target && eligible(row)))
        return yield* refuses("The selected device is no longer paired.");
      const first: FirstDeviceChallenge = {
        kind: "pending",
        id: NodeCrypto.randomUUID(),
        sessionId: target,
        code: NodeCrypto.randomInt(1_000_000).toString().padStart(6, "0"),
        expiresAt: now + FIRST_DEVICE_WINDOW_MS,
        failures: 0,
      };
      return { next: { ...state, first }, value: { id: first.id, expiresAt: first.expiresAt } };
    }),
  );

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
      if (rows.some((row) => countsAsPerson(row, confirmed)))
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
      return {
        next: {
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

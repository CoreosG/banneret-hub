import type { AuthClientSession } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { AuthSessionRepository } from "../persistence/AuthSessions.ts";

const confirmableSubjects = new Set(["one-time-token", "cloud-connect"]);
const activityWriteInterval = Duration.toMillis(Duration.minutes(5));

// Keep the full inactivity window even when a recent request fell inside the write interval.
export const pairingInactivityCutoff = (now: number) =>
  now - Duration.toMillis(Duration.days(7)) - activityWriteInterval;

export const isConfirmableDevice = (row: Pick<AuthClientSession, "subject" | "client">) =>
  row.client.deviceType !== "bot" && confirmableSubjects.has(row.subject);

export const pairingActivity = (row: Pick<AuthClientSession, "issuedAt" | "lastConnectedAt">) =>
  (row.lastConnectedAt ?? row.issuedAt).epochMilliseconds;

/** Reuse the auth session's timestamp. A burst of authenticated requests needs only one write. */
export const notePairingActivity = Effect.fn("Banneret.notePairingActivity")(
  function* (
    sessions: Pick<AuthSessionRepository["Service"], "getById" | "setLastConnectedAt">,
    sessionId: AuthClientSession["sessionId"],
  ) {
    const row = Option.getOrUndefined(yield* sessions.getById({ sessionId }));
    if (row === undefined || !isConfirmableDevice(row)) return;
    const now = yield* DateTime.now;
    if (now.epochMilliseconds - pairingActivity(row) >= activityWriteInterval)
      yield* sessions.setLastConnectedAt({ sessionId, lastConnectedAt: now });
  },
  Effect.ignore({ log: true }),
);

export const afterPairingActivity =
  (...args: Parameters<typeof notePairingActivity>) =>
  <A, E, R>(next: Effect.Effect<A, E, R>) =>
    Effect.andThen(notePairingActivity(...args), next);

export const recordAuthenticatedPairingActivity = (
  session: Pick<AuthClientSession, "subject" | "client" | "sessionId">,
  store: {
    readonly recordPairingActivity: (id: AuthClientSession["sessionId"]) => Effect.Effect<void>;
  },
) => (isConfirmableDevice(session) ? store.recordPairingActivity(session.sessionId) : Effect.void);

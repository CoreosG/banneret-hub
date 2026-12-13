import type { AuthClientSession, AuthSessionId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import {
  MalformedWebSocketTokenError,
  SessionStore,
  type SessionCredentialInternalError,
} from "../auth/SessionStore.ts";
import { ServerConfig } from "../config.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";
import { removeUnusedPairings } from "./unusedPairings.ts";
import { requireLocalDesktopRequest } from "./desktopConfirmation.ts";
import { preparePeerLinkRegistry, restorePeerLinkRegistration } from "./peerLinkEnvironment.ts";

const confirmableSubjects = new Set(["one-time-token", "cloud-connect"]);
const activityWriteInterval = Duration.toMillis(Duration.minutes(5));

// Keep the full inactivity window even when a recent request fell inside the write interval.
export const pairingInactivityCutoff = (now: number) =>
  now - Duration.toMillis(Duration.days(7)) - activityWriteInterval;

export const isConfirmableDevice = (row: {
  readonly subject: string;
  readonly client: Pick<AuthClientSession["client"], "deviceType">;
}) => row.client.deviceType !== "bot" && confirmableSubjects.has(row.subject);

export const pairingActivity = (row: Pick<AuthClientSession, "issuedAt" | "lastConnectedAt">) =>
  (row.lastConnectedAt ?? row.issuedAt).epochMilliseconds;

/** Reuse the auth session's timestamp. A burst of authenticated requests needs only one write. */
const notePairingActivity = Effect.fn("Banneret.notePairingActivity")(
  function* (
    sessions: Pick<AuthSessionRepository["Service"], "getById" | "setLastConnectedAt">,
    sessionId: AuthSessionId,
  ) {
    const row = Option.getOrUndefined(yield* sessions.getById({ sessionId }));
    if (row === undefined || !isConfirmableDevice(row)) return;
    const now = yield* DateTime.now;
    if (now.epochMilliseconds - pairingActivity(row) >= activityWriteInterval)
      yield* sessions.setLastConnectedAt({ sessionId, lastConnectedAt: now });
  },
  Effect.ignore({ log: true }),
);

type AuthSessions = SessionStore["Service"];

export interface PairingCleanup {
  readonly listActive: AuthSessions["listActive"];
  readonly revokeInactive: (
    sessionId: AuthSessionId,
    cutoff: number,
    reviewedActivity?: number,
  ) => Effect.Effect<boolean, SessionCredentialInternalError | SqlError.SqlError>;
}

const pairingLifecycle = Symbol("Hub pairing lifecycle");
type HubSessions = AuthSessions & {
  readonly [pairingLifecycle]: PairingCleanup & {
    readonly recordActivity: (sessionId: AuthSessionId) => Effect.Effect<void>;
  };
};

export const pairingLifecycleOf = (sessions: AuthSessions | undefined) =>
  (sessions as HubSessions | undefined)?.[pairingLifecycle];

/** Coordinate the last activity check with the normal session revocation and its removal event. */
export const pairingSessionLayer = Layer.effect(
  SessionStore,
  Effect.gen(function* () {
    const sessions = yield* SessionStore;
    const repository = yield* AuthSessionRepository;
    const sql = yield* SqlClient.SqlClient;
    const config = yield* ServerConfig;
    yield* preparePeerLinkRegistry(sql).pipe(Effect.ignore({ log: true }));
    const gate = yield* Semaphore.make(1);
    const locked = gate.withPermits(1);
    const revokeInactive = Effect.fn("Banneret.revokeInactivePairing")(
      function* (sessionId: AuthSessionId, cutoff: number, reviewedActivity?: number) {
        const row = (yield* sessions.listActive()).find((entry) => entry.sessionId === sessionId);
        if (
          !row ||
          row.connected ||
          !isConfirmableDevice(row) ||
          pairingActivity(row) > cutoff ||
          (reviewedActivity !== undefined && pairingActivity(row) !== reviewedActivity)
        )
          return false;
        return yield* sessions.revoke(sessionId);
      },
      (effect) => locked(sql.withTransaction(effect)),
    );
    return {
      ...sessions,
      issue: (input) =>
        sessions
          .issue(input)
          .pipe(
            Effect.tap(() =>
              input?.subject === "desktop-bootstrap"
                ? removeUnusedPairings(
                    { listActive: sessions.listActive, revokeInactive },
                    "duplicates",
                    () => true,
                  ).pipe(Effect.provideService(ServerConfig, config), Effect.ignore({ log: true }))
                : Effect.void,
            ),
          ),
      verify: (token) =>
        sessions
          .verify(token)
          .pipe(
            Effect.tap((session) =>
              session.peerLink === true
                ? restorePeerLinkRegistration(sql, session.sessionId).pipe(
                    Effect.ignore({ log: true }),
                  )
                : Effect.void,
            ),
          ),
      verifyWebSocketToken: (ticket) =>
        sessions.verifyWebSocketToken(ticket).pipe(
          Effect.tap(({ subject }) =>
            requireLocalDesktopRequest(subject).pipe(
              // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
              Effect.mapError(() => new MalformedWebSocketTokenError({})),
            ),
          ),
        ),
      markConnected: (sessionId) => locked(sessions.markConnected(sessionId)),
      markDisconnected: (sessionId) =>
        locked(
          notePairingActivity(repository, sessionId).pipe(
            Effect.andThen(sessions.markDisconnected(sessionId)),
          ),
        ),
      [pairingLifecycle]: {
        listActive: sessions.listActive,
        recordActivity: (sessionId) => locked(notePairingActivity(repository, sessionId)),
        revokeInactive,
      },
    } satisfies HubSessions;
  }),
);

/** Called after authentication succeeds, including a proof when the credential requires one. */
export const recordAuthenticatedPairingActivity = (
  session: Pick<AuthClientSession, "subject" | "sessionId">,
  sessions: AuthSessions,
) =>
  confirmableSubjects.has(session.subject)
    ? (pairingLifecycleOf(sessions)?.recordActivity(session.sessionId) ?? Effect.void)
    : Effect.void;

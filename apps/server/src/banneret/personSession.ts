// A paired session counts after confirmation by a counted device or the local first-device command.
import {
  AuthAccessWriteScope,
  type AuthSessionId,
  PersonDeviceError,
  type AuthClientSession,
  type PersonDeviceRequest,
  type PersonDeviceStates,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  FIRST_DEVICE_MAX_ATTEMPTS,
  readPersonDevices,
  readPersonDevicesAt,
  updatePersonDevices,
} from "./personDeviceStore.ts";

// Subjects that need no confirmation: the desktop launch and the startup link. A CLI-issued session is a `bot`
// and never counts, whatever subject it was given.
const ROOT_SUBJECTS = new Set(["desktop-bootstrap", "administrative-bootstrap"]);
// Paired with a link or approved through T3 Connect: it counts only once a counted device confirms it, so an
// agent that mints a link or approves its own Connect request cannot become the person.
const CONFIRMABLE_SUBJECTS = new Set(["one-time-token", "cloud-connect"]);
const DEV_TOKEN_SUBJECT = "reusable-dev-token";
/** True when the server runs from source, as dev and test stacks do; a built or packaged server never does. */
const runsFromSource = import.meta.url.endsWith(".ts");

export const isConfirmableDevice = (row: Pick<AuthClientSession, "subject" | "client">) =>
  row.client.deviceType !== "bot" && CONFIRMABLE_SUBJECTS.has(row.subject);

type SessionAuth = Pick<EnvironmentAuth.EnvironmentAuth["Service"], "listClientSessions">;
type Caller = Pick<EnvironmentAuth.AuthenticatedSession, "sessionId" | "scopes">;

/**
 * Whether a listed session counts as the person's, given the sessions the person confirmed. The dev token is
 * the operator's own on a dev or test stack; it never counts in a built or packaged server, whatever the
 * runtime configuration says.
 */
export const countsAsPerson = (
  row: Pick<AuthClientSession, "sessionId" | "subject" | "client">,
  confirmed: ReadonlySet<string>,
  fromSource: boolean = runsFromSource,
) =>
  row.client.deviceType !== "bot" &&
  (ROOT_SUBJECTS.has(row.subject) ||
    (row.subject === DEV_TOKEN_SUBJECT && fromSource) ||
    (CONFIRMABLE_SUBJECTS.has(row.subject) && confirmed.has(row.sessionId)));

/**
 * A person's session, judged from facts the server set, never from the device type a client says it is.
 * Used wherever an agent answering as its person would do harm.
 */
export const isVerifiedPersonSession = Effect.fn("BanneretPersonDevices.verify")(
  function* (session: Pick<Caller, "sessionId">, auth: SessionAuth) {
    const current = (yield* auth.listClientSessions(session.sessionId)).find((row) => row.current);
    return (
      current !== undefined &&
      countsAsPerson(current, new Set((yield* readPersonDevices)?.confirmed))
    );
  },
  Effect.orElseSucceed(() => false),
);

const refuse = (code: PersonDeviceError["code"], message: string) =>
  new PersonDeviceError({ code, message });

const statesOf = Effect.fn("BanneretPersonDevices.states")(function* (
  session: Pick<Caller, "sessionId">,
  auth: SessionAuth,
) {
  const rows = yield* auth.listClientSessions(session.sessionId);
  const state = yield* readPersonDevices;
  const confirmed = new Set(state?.confirmed);
  const counting = rows.filter((row) => countsAsPerson(row, confirmed)).length;
  const first = state?.first;
  const current = rows.find((row) => row.current);
  const now = yield* Clock.currentTimeMillis;
  const firstDeviceCode =
    counting === 0 &&
    current !== undefined &&
    isConfirmableDevice(current) &&
    first?.kind === "pending" &&
    first.sessionId === session.sessionId &&
    first.expiresAt > now &&
    first.failures < FIRST_DEVICE_MAX_ATTEMPTS
      ? first.code
      : null;
  const canConfirm = current !== undefined && countsAsPerson(current, confirmed);
  const listed = rows.map((row) => {
    const counts = countsAsPerson(row, confirmed);
    const { client } = row;
    return {
      sessionId: row.sessionId,
      current: row.current,
      label:
        client.label ?? ([client.os, client.browser].filter(Boolean).join(" · ") || row.subject),
      detail: [
        client.deviceType === "unknown" ? undefined : client.deviceType,
        client.os,
        client.browser,
        client.ipAddress,
      ]
        .filter(Boolean)
        .join(" · "),
      counts,
      confirmable: !counts && isConfirmableDevice(row),
    };
  });
  // Names, addresses and session ids are the person's: a session that does not count gets the count alone.
  return {
    canConfirm,
    firstDeviceAvailable: state !== null && counting === 0,
    firstDeviceCode,
    unconfirmed: listed.filter((device) => device.confirmable).length,
    devices: canConfirm ? listed : [],
  } satisfies PersonDeviceStates;
});

type ListSessions = (
  currentSessionId: AuthSessionId,
) => Effect.Effect<ReadonlyArray<AuthClientSession>, EnvironmentAuth.ServerAuthInternalError>;

let revocationGuardOn = false;
/** The Hub's server turns this on; the CLI, and upstream's own tests of the session store, never do. */
export const enableRevocationGuard = () => {
  revocationGuardOn = true;
};

/**
 * Revoking another session is the person's: a caller that does not count is refused, and so is a revoke that
 * would leave no counting session. Called from the session store's two revoke paths.
 */
export const guardRevocation = (
  config: { readonly stateDir: string },
  list: ListSessions,
  currentSessionId: AuthSessionId,
  targetSessionId?: AuthSessionId,
) =>
  revocationGuardOn
    ? Effect.gen(function* () {
        const rows = yield* list(currentSessionId);
        const confirmed = new Set(readPersonDevicesAt(config.stateDir)?.confirmed);
        const counting = rows.filter(
          (row) => countsAsPerson(row, confirmed) && row.sessionId !== targetSessionId,
        );
        if (
          !rows.some((row) => row.current && countsAsPerson(row, confirmed)) ||
          counting.length === 0
        )
          return yield* new EnvironmentAuth.ServerAuthForbiddenOperationError({});
      })
    : Effect.void;

/** The same check for "revoke all others", whose callers expect a revocation error, not a refusal. */
export const guardRevokeOthers = (
  config: { readonly stateDir: string },
  list: ListSessions,
  currentSessionId: AuthSessionId,
) =>
  Effect.mapError(
    guardRevocation(config, list, currentSessionId),
    (cause) => new EnvironmentAuth.ServerAuthOtherSessionsRevocationError({ cause }),
  );

/**
 * Settings' view of paired devices, and the person's confirmation of one, from a device that already counts.
 * An agent's own session never does, so it cannot confirm itself or another it paired. Either answer is the
 * devices as they stand after.
 */
export const personDevicesHandler = (session: Caller, auth: SessionAuth) =>
  Effect.fn("BanneretPersonDevices.handle")(function* (input: PersonDeviceRequest) {
    if (input.action === "list") return yield* statesOf(session, auth);
    if (
      !session.scopes.includes(AuthAccessWriteScope) ||
      !(yield* isVerifiedPersonSession(session, auth))
    )
      return yield* refuse(
        "not_person",
        "Only a confirmed device of the person can confirm another.",
      );
    yield* updatePersonDevices((state) =>
      Effect.gen(function* () {
        const rows = yield* auth.listClientSessions(session.sessionId);
        const ids = new Set(state.confirmed);
        if (!rows.some((row) => row.current && countsAsPerson(row, ids)))
          return yield* refuse("not_person", "Only a confirmed device can confirm another.");
        const target = rows.find((row) => row.sessionId === input.sessionId);
        if (!target) return yield* refuse("not_found", "That device is no longer paired.");
        if (!isConfirmableDevice(target))
          return yield* refuse("not_confirmable", "Only a paired device can be confirmed.");
        const live = new Set(rows.map((row) => String(row.sessionId)));
        const confirmed = new Set(state.confirmed.filter((id) => live.has(id)));
        if (input.confirmed) confirmed.add(input.sessionId);
        else {
          confirmed.delete(input.sessionId);
          if (!rows.some((row) => countsAsPerson(row, confirmed)))
            return yield* refuse(
              "last_counting_device",
              "Confirm another device before unconfirming the last confirmed device.",
            );
        }
        return { next: { ...state, confirmed: [...confirmed] }, value: undefined };
      }),
    );
    return yield* statesOf(session, auth);
  });

/** The confirmation notice is shared. Only the selected session sees that a challenge is open. */
export const firstDeviceChanges = (session: Caller, auth: SessionAuth) =>
  Stream.tick("5 seconds").pipe(
    Stream.mapEffect(() =>
      Effect.gen(function* () {
        const rows = yield* auth.listClientSessions(session.sessionId);
        const state = yield* readPersonDevices;
        const confirmed = new Set(state?.confirmed);
        const firstDeviceAvailable =
          state !== null && !rows.some((row) => countsAsPerson(row, confirmed));
        const first = state?.first;
        const now = yield* Clock.currentTimeMillis;
        return {
          firstDeviceAvailable,
          confirmedAt: first?.kind === "confirmed" && !firstDeviceAvailable ? first.at : null,
          challenge:
            firstDeviceAvailable &&
            first?.kind === "pending" &&
            first.sessionId === session.sessionId &&
            first.expiresAt > now &&
            first.failures < FIRST_DEVICE_MAX_ATTEMPTS
              ? first.id
              : null,
        };
      }),
    ),
    Stream.changesWith(
      (a, b) =>
        a.firstDeviceAvailable === b.firstDeviceAvailable &&
        a.confirmedAt === b.confirmedAt &&
        a.challenge === b.challenge,
    ),
  );

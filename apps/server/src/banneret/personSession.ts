import {
  resolveWorkspacePolicy,
  anyWorkspacePolicy,
  WorkspacePolicyContext,
} from "./workspacePolicy.ts";
// A paired session counts after confirmation by a counted device or the local first-device command.
// oxlint-disable effecttsgo/node-builtin-import -- Each confirmation change has a unique revision.
import * as NodeCrypto from "node:crypto";
import {
  AuthAccessWriteScope,
  type AuthSessionId,
  type AuthEnvironmentScope,
  PersonDeviceError,
  type AuthClientSession,
  type PersonDeviceRequest,
  type PersonDeviceStates,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { deviceIdentityChallenge, proveDeviceIdentity } from "./personDeviceIdentity.ts";
import {
  applyOwnerConfirmations,
  confirmationHost,
  confirmationIdentities,
  ownerDeviceKeys,
  localShellIdentity,
  exactPairingIdentity,
  ownerShellAuthorization,
  recordLocalDecision,
  retainedOwnerDecisions,
  signShellWithdrawal,
  verifyLocalDecision,
  withdrawnPairing,
  withoutWithdrawnDevice,
} from "./ownerConfirmationState.ts";
import { OwnerGossip } from "./ownerDecisionGossip.ts";
import { hasVerifiedPeerKey, linkedOrchestratorDevices } from "./peerLinkEnvironment.ts";
import {
  isConfirmableDevice,
  pairingActivity,
  type PairingCleanup,
  pairingLifecycleOf,
  pairingSessionLayer,
  recordAuthenticatedPairingActivity,
} from "./pairingActivity.ts";
import { removablePairings, removeUnusedPairings } from "./unusedPairings.ts";
import { localBootstrapGrants, requireLocalDesktopRequest } from "./desktopConfirmation.ts";
import {
  FIRST_DEVICE_MAX_ATTEMPTS,
  openDeviceChallenge,
  readPersonDevices,
  readPersonDevicesAt,
  updatePersonDevices,
  withoutUnsignedImports,
} from "./personDeviceStore.ts";

// Subjects that need no confirmation: the desktop launch and the startup link. A CLI-issued session is a `bot`
// and never counts, whatever subject it was given.
const ROOT_SUBJECTS = new Set(["desktop-bootstrap", "administrative-bootstrap"]);
// Paired with a link or approved through T3 Connect: it counts only once a counted device confirms it, so an
// agent that mints a link or approves its own Connect request cannot become the person.
const DEV_TOKEN_SUBJECTS = new Set(["reusable-dev-token", "reusable-dev-token-child"]);
/** True when the server runs from source, as dev and test stacks do; a built or packaged server never does. */
const runsFromSource = import.meta.url.endsWith(".ts");

export { isConfirmableDevice } from "./pairingActivity.ts";
export const environmentAuthStores = Layer.merge(pairingSessionLayer, localBootstrapGrants);

export const authenticatedHttpSession = (
  session: Pick<AuthClientSession, "subject" | "sessionId">,
  sessions: SessionStore["Service"],
  request: HttpServerRequest,
) =>
  requireLocalDesktopRequest(session.subject, request).pipe(
    Effect.andThen(recordAuthenticatedPairingActivity(session, sessions)),
  );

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
    (fromSource && DEV_TOKEN_SUBJECTS.has(row.subject)) ||
    (isConfirmableDevice(row) && confirmed.has(row.sessionId)));

/**
 * A person's session, judged from facts the server set, never from the device type a client says it is.
 * Used wherever an agent answering as its person would do harm.
 */
export const isVerifiedPersonSession = Effect.fn("BanneretPersonDevices.verify")(
  function* (
    session: Pick<Caller, "sessionId">,
    auth: SessionAuth,
    requiredScope: AuthEnvironmentScope = AuthAccessWriteScope,
  ) {
    const current = (yield* auth.listClientSessions(session.sessionId)).find((row) => row.current);
    if (!current) return false;
    if (yield* resolveWorkspacePolicy("deviceConfirmation", { sessionId: session.sessionId }))
      return countsAsPerson(current, new Set((yield* readPersonDevices)?.confirmed));
    return (
      countsAsPerson(current, new Set()) ||
      (isConfirmableDevice(current) &&
        (current.permissions ?? current.scopes)?.includes(requiredScope) === true)
    );
  },
  Effect.orElseSucceed(() => false),
);

/** A paired device nobody has confirmed. The desktop app, and sessions no device holds, are not one. */
export const isUnconfirmedDevice = Effect.fn("BanneretPersonDevices.unconfirmed")(
  function* (session: Pick<Caller, "sessionId">, auth: SessionAuth) {
    const current = (yield* auth.listClientSessions(session.sessionId)).find((row) => row.current);
    if (!current || !isConfirmableDevice(current)) return false;
    return !countsAsPerson(current, new Set((yield* readPersonDevices)?.confirmed));
  },
  Effect.orElseSucceed(() => true),
);

/** Confirmation of the exact pairing remains evidence of ownership for work it already started. */
export const wasConfirmedDevice = (sessionId: string) =>
  Effect.map(readPersonDevices, (state) => state?.confirmed.includes(sessionId) === true);

/** A linked machine its person has not confirmed here. Unreadable counts as unconfirmed. */
export const isUnconfirmedLink = (sessionId: string) =>
  wasConfirmedDevice(sessionId).pipe(
    Effect.map((confirmed) => !confirmed),
    Effect.orElseSucceed(() => true),
  );

export const wasConfirmedPeer = Effect.fn("BanneretPersonDevices.wasConfirmedPeer")(function* (
  sessionId: string,
) {
  return (yield* wasConfirmedDevice(sessionId)) && (yield* hasVerifiedPeerKey(sessionId));
});

/** A request arriving over the link still needs its own live pairing. */
export const confirmedIncomingDevice = Effect.fn("BanneretPersonDevices.confirmedIncoming")(
  function* (sessionId: string) {
    if (!(yield* wasConfirmedDevice(sessionId))) return undefined;
    const [device] = yield* linkedOrchestratorDevices(sessionId).pipe(
      Effect.orElseSucceed(() => []),
    );
    return device;
  },
);

const refuse = (code: PersonDeviceError["code"], message: string) =>
  new PersonDeviceError({ code, message });

const deviceLabel = ({ client, subject }: AuthClientSession) =>
  client.label ?? ([client.os, client.browser].filter(Boolean).join(" · ") || subject);

const statesOf = Effect.fn("BanneretPersonDevices.states")(function* (
  session: Caller,
  auth: SessionAuth,
) {
  if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) {
    const canManage = session.scopes.includes(AuthAccessWriteScope);
    const rows = canManage ? yield* auth.listClientSessions(session.sessionId) : [];
    const dormant: PersonDeviceStates = {
      canConfirm: canManage,
      firstDeviceAvailable: false,
      firstDeviceCode: null,
      unconfirmed: 0,
      unused: 0,
      devices: rows.map((row) => ({
        sessionId: row.sessionId,
        current: row.current,
        label: deviceLabel(row),
        lastSeen: pairingActivity(row),
        detail: "",
        counts: true,
        confirmable: false,
      })),
    };
    return dormant;
  }
  const rows = yield* auth.listClientSessions(session.sessionId);
  const state = yield* readPersonDevices;
  const confirmed = new Set(state?.confirmed);
  const counting = rows.filter((row) => countsAsPerson(row, confirmed));
  const current = rows.find((row) => row.current);
  const now = yield* Clock.currentTimeMillis;
  const first = openDeviceChallenge(state?.first, now);
  const firstDeviceCode =
    current !== undefined &&
    isConfirmableDevice(current) &&
    first !== undefined &&
    (first.additional === true || counting.length === 0) &&
    first.sessionId === session.sessionId &&
    first.failures < FIRST_DEVICE_MAX_ATTEMPTS
      ? first.code
      : null;
  const canConfirm =
    session.scopes.includes(AuthAccessWriteScope) && counting.some((row) => row.current);
  const confirmers = counting.filter((row) =>
    (row.permissions ?? row.scopes)?.includes(AuthAccessWriteScope),
  );
  const confirmer = confirmers.find((row) => row.subject === "desktop-bootstrap") ?? confirmers[0];
  const identityChallenge =
    current && (isConfirmableDevice(current) || counting.includes(current))
      ? yield* deviceIdentityChallenge(session.sessionId).pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  const links = yield* linkedOrchestratorDevices().pipe(Effect.orElseSucceed(() => []));
  const devices = new Map(links.map((link) => [link.sessionId, link]));
  const identities = canConfirm
    ? new Map((yield* confirmationIdentities()).map((row) => [row.sessionId, row.identity]))
    : new Map<string, string>();
  const duplicates = new Set(
    removablePairings(rows, confirmed, "duplicates", now, session.sessionId, first?.sessionId).map(
      ({ row }) => row.sessionId,
    ),
  );
  const canSign =
    canConfirm &&
    state !== null &&
    identities.size > 0 &&
    (yield* ownerDeviceKeys(state)).has(session.sessionId);
  const shellIdentity = canSign ? yield* localShellIdentity : undefined;
  const listed = rows.map((row) => {
    const counts = countsAsPerson(row, confirmed);
    const { client } = row;
    const linked = devices.get(row.sessionId);
    const confirmationIdentity = identities.get(row.sessionId);
    return {
      sessionId: row.sessionId,
      current: row.current,
      label: deviceLabel(row),
      lastSeen: pairingActivity(row),
      detail: [
        client.deviceType === "unknown" ? undefined : client.deviceType,
        client.os,
        client.browser,
        client.ipAddress,
      ]
        .filter(Boolean)
        .join(" · "),
      counts,
      ...(confirmationIdentity && { confirmationIdentity }),
      ...(state?.verifiedApplied?.[row.sessionId] && {
        confirmedOn: state.verifiedApplied[row.sessionId],
      }),
      ...(duplicates.has(row.sessionId) && { desktopDuplicate: true as const }),
      confirmable: linked ? !confirmed.has(row.sessionId) : !counts && isConfirmableDevice(row),
      ...(linked && {
        ...(linked.publicKey &&
          linked.environmentId && {
            pairingKey: `${linked.environmentId}:${linked.publicKey}`,
          }),
        linkedDevice:
          linked.publicKey === null ? ("ownership" as const) : ("organization" as const),
      }),
    };
  });
  const shellAuthorization =
    state && shellIdentity
      ? ownerShellAuthorization(state, shellIdentity.slice("shell:".length))
      : undefined;
  // An unconfirmed device sees only the confirmation route, not other pairings' details.
  return {
    canConfirm,
    ...(canSign && { confirmationHost: yield* confirmationHost }),
    ...(state &&
      shellIdentity && {
        shellKey: shellIdentity,
        ...(shellAuthorization && { shellAuthorization }),
      }),
    ...(canConfirm || !confirmer
      ? {}
      : {
          confirmFrom:
            confirmer.subject === "desktop-bootstrap"
              ? "the local desktop app"
              : deviceLabel(confirmer),
        }),
    firstDeviceAvailable: state !== null && counting.length === 0,
    firstDeviceCode,
    ...(identityChallenge && { identityChallenge }),
    unconfirmed: listed.filter((device) => device.confirmable).length,
    unused:
      state !== null && canConfirm && session.scopes.includes(AuthAccessWriteScope)
        ? removablePairings(rows, confirmed, "expiry", now, session.sessionId, first?.sessionId)
            .length
        : 0,
    devices: canConfirm ? listed : [],
  } satisfies PersonDeviceStates;
});

export const sweepUnusedPairings = (sessions: PairingCleanup) =>
  removeUnusedPairings(sessions, "expiry", () => true).pipe(
    Effect.asVoid,
    Effect.catch((cause) => Effect.logWarning("Could not remove unused paired devices.", cause)),
  );

export const pairingCleanupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sessions = yield* SessionStore;
    // Asked each time: a company may turn device confirmation on while the server runs.
    yield* Effect.gen(function* () {
      if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) return;
      const lifecycle = pairingLifecycleOf(sessions);
      if (lifecycle === undefined) return yield* Effect.die("Missing Hub pairing lifecycle");
      yield* sweepUnusedPairings(lifecycle);
    }).pipe(
      Effect.repeat(Schedule.spaced("1 hour")),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);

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
        if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) return;
        const rows = yield* list(currentSessionId);
        const stored = readPersonDevicesAt(config.stateDir);
        const confirmed = new Set(stored ? withoutUnsignedImports(stored).confirmed : []);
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
export const personDevicesHandler = (
  session: Caller,
  auth: SessionAuth,
  cleanup?: PairingCleanup,
) =>
  Effect.fn("BanneretPersonDevices.handle")(function* (input: PersonDeviceRequest) {
    if (input.action === "list" || !(yield* anyWorkspacePolicy("deviceConfirmation")))
      return yield* statesOf(session, auth);
    if (input.action === "identify") {
      const current = (yield* auth.listClientSessions(session.sessionId)).find(
        (row) => row.current,
      );
      const unidentified = refuse("not_confirmable", "Could not identify this paired device.");
      if (
        !current ||
        (!isConfirmableDevice(current) && !(yield* isVerifiedPersonSession(session, auth)))
      )
        return yield* unidentified;
      // Under the confirmation lock, so no withdrawal lands between the binding and this check.
      yield* updatePersonDevices((state) =>
        Effect.gen(function* () {
          const identity = yield* proveDeviceIdentity(session.sessionId, input.proof);
          if (!identity) return yield* unidentified;
          const next = withoutWithdrawnDevice(state, session.sessionId, identity.thumbprint);
          // The confirmation goes first: if either write fails, the device is asked to identify again.
          return { ...(next !== state && { next }), value: undefined, afterCommit: identity.adopt };
        }),
      );
      return yield* statesOf(session, auth);
    }
    // Managing devices reaches every workspace that asks for confirmation.
    if (
      !session.scopes.includes(AuthAccessWriteScope) ||
      !(yield* isVerifiedPersonSession(session, auth).pipe(
        Effect.provideService(WorkspacePolicyContext, { anyWorkspace: true }),
      ))
    )
      return yield* refuse("not_person", "Only a confirmed device can manage paired devices.");
    if (input.action === "remove-unused" || input.action === "remove-duplicates") {
      if (cleanup === undefined)
        return yield* refuse("unavailable", "Could not remove unused paired devices.");
      yield* removeUnusedPairings(
        cleanup,
        input.action === "remove-duplicates" ? "duplicates" : "expiry",
        (rows, confirmed) =>
          rows.some((row) => row.sessionId === session.sessionId && countsAsPerson(row, confirmed)),
        session.sessionId,
      );
      return yield* statesOf(session, auth);
    }
    yield* updatePersonDevices((state) =>
      Effect.gen(function* () {
        const rows = yield* auth.listClientSessions(session.sessionId);
        const ids = new Set(state.confirmed);
        if (!rows.some((row) => row.current && countsAsPerson(row, ids)))
          return yield* refuse("not_person", "Only a confirmed device can confirm another.");
        const identities = yield* confirmationIdentities();
        if (input.action === "apply-confirmation") {
          const result = yield* applyOwnerConfirmations(
            state,
            identities,
            [input.decision],
            session.sessionId,
          );
          const gossip = (yield* Effect.serviceOption(OwnerGossip)).valueOrUndefined;
          return {
            ...(result.state !== state && { next: result.state }),
            ...(gossip && {
              afterCommit: Effect.sync(() =>
                gossip.refresh(retainedOwnerDecisions(result.state, identities), result.accepted),
              ),
            }),
            value: undefined,
          };
        }
        const target = rows.find((row) => row.sessionId === input.sessionId);
        if (!target) return yield* refuse("not_found", "That device is no longer paired.");
        const linked =
          !isConfirmableDevice(target) &&
          (yield* linkedOrchestratorDevices(target.sessionId).pipe(Effect.orElseSucceed(() => [])))
            .length === 1;
        if (!isConfirmableDevice(target) && !linked)
          return yield* refuse("not_confirmable", "Only a paired device can be confirmed.");
        const identity =
          identities.find((row) => row.sessionId === input.sessionId)?.identity ??
          (linked ? `link:${input.sessionId}` : exactPairingIdentity(input.sessionId));
        if (
          input.confirmed &&
          (state.denied?.includes(identity) ||
            state.denied?.includes(exactPairingIdentity(input.sessionId)))
        )
          return yield* withdrawnPairing();
        const denied = new Set(state.denied);
        const applied = { ...state.verifiedApplied };
        const confirmed = new Set(state.confirmed);
        if (!input.confirmed) {
          denied.add(identity);
          for (const row of identities) {
            if (row.identity !== identity) continue;
            confirmed.delete(row.sessionId);
            delete applied[row.sessionId];
          }
        }
        delete applied[input.sessionId];
        if (input.confirmed) confirmed.add(input.sessionId);
        else {
          confirmed.delete(input.sessionId);
          if (!linked && !rows.some((row) => countsAsPerson(row, confirmed)))
            return yield* refuse(
              "last_counting_device",
              "Confirm another device before unconfirming the last confirmed device.",
            );
        }
        const first =
          input.confirmed &&
          state.first?.kind === "pending" &&
          state.first.sessionId === input.sessionId
            ? null
            : state.first;
        const decision = !state.denied?.includes(identity)
          ? input.decision
            ? yield* verifyLocalDecision(
                state,
                identity,
                input.confirmed,
                session.sessionId,
                input.decision,
              )
            : !input.confirmed
              ? yield* signShellWithdrawal(identity)
              : undefined
          : undefined;
        return {
          next: {
            ...state,
            confirmed: [...confirmed],
            first,
            verifiedApplied: applied,
            denied: [...denied],
            ...(decision && { ownerDecisions: recordLocalDecision(state, identity, decision) }),
            revision: NodeCrypto.randomUUID(),
          },
          value: undefined,
        };
      }),
    );
    return yield* statesOf(session, auth);
  });

/** The confirmation notice is shared. Only the selected session sees that a challenge is open. */
export const firstDeviceChanges = (session: Caller, auth: SessionAuth) =>
  Stream.tick("5 seconds").pipe(
    Stream.mapEffect(() =>
      Effect.gen(function* () {
        if (!(yield* anyWorkspacePolicy("deviceConfirmation")))
          return { firstDeviceAvailable: false, confirmedAt: null, challenge: null };
        const rows = yield* auth.listClientSessions(session.sessionId);
        const state = yield* readPersonDevices;
        const confirmed = new Set(state?.confirmed);
        const firstDeviceAvailable =
          state !== null && !rows.some((row) => countsAsPerson(row, confirmed));
        const first = state?.first;
        const now = yield* Clock.currentTimeMillis;
        return {
          ...((yield* isUnconfirmedDevice(session, auth)) && { unconfirmed: true as const }),
          firstDeviceAvailable,
          ...(state?.revision && { confirmationRevision: state.revision }),
          confirmedAt: first?.kind === "confirmed" && !firstDeviceAvailable ? first.at : null,
          challenge:
            first?.kind === "pending" &&
            (first.additional === true || firstDeviceAvailable) &&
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
        a.confirmationRevision === b.confirmationRevision &&
        a.confirmedAt === b.confirmedAt &&
        a.challenge === b.challenge &&
        a.unconfirmed === b.unconfirmed,
    ),
  );

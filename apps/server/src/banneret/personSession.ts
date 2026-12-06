// Banneret Hub: whether a WebSocket session belongs to the person. An agent with a shell can mint a pairing
// link and pair itself, so a pairing alone proves nothing: a paired device counts as the person's only after
// the person confirms it on a device that already does. The desktop app's own launch, the startup link and
// T3 Connect are the roots that need no confirmation, as is the operator's own dev token.
import {
  AuthAccessWriteScope,
  type AuthSessionId,
  PersonDeviceError,
  type AuthClientSession,
  type PersonDeviceRequest,
  type PersonDeviceStates,
} from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a synchronous read, for the session store's own revoke path
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { workspacesFilePath } from "./Workspaces.ts";

/**
 * Whether an MCP client session is the person's own local CLI: the test that lets `t3 thread
 * cross-workspace` and `t3 thread scratch-owners` act for the person. A thread's agent, a linked
 * environment or a lesser grant is never that.
 */
export const isLocalCliPerson = (
  client:
    | {
        readonly localCli?: boolean | undefined;
        readonly linked?: boolean | undefined;
        readonly access: string;
      }
    | undefined,
) => client?.localCli === true && client.linked !== true && client.access === "full-access";

// Subjects that need no confirmation: the desktop launch and the startup link. A CLI-issued session is a `bot`
// and never counts, whatever subject it was given.
const ROOT_SUBJECTS = new Set(["desktop-bootstrap", "administrative-bootstrap"]);
// Paired with a link or approved through T3 Connect: it counts only once a counted device confirms it, so an
// agent that mints a link or approves its own Connect request cannot become the person.
const CONFIRMABLE_SUBJECTS = new Set(["one-time-token", "cloud-connect"]);
const DEV_TOKEN_SUBJECT = "reusable-dev-token";
/** True when the server runs from source, as dev and test stacks do; a built or packaged server never does. */
const runsFromSource = import.meta.url.endsWith(".ts");

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const lock = Semaphore.makeUnsafe(1);
const confirmedFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "confirmed-devices.json");
});
/** An unreadable file reads as nothing confirmed: no pairing is trusted by mistake. */
const readConfirmedAt = (stateDir: string): ReadonlySet<string> => {
  try {
    const ids: unknown = JSON.parse(
      NodeFS.readFileSync(`${stateDir}/banneret/confirmed-devices.json`, "utf8"),
    );
    return new Set(
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set<string>();
  }
};
const readConfirmed = Effect.map(ServerConfig.ServerConfig, (config) =>
  readConfirmedAt(config.stateDir),
);
const writeConfirmed = Effect.fn("BanneretPersonDevices.write")(function* (
  ids: ReadonlySet<string>,
) {
  const file = yield* confirmedFile;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* encodeIds([...ids]));
  yield* fs.rename(file + ".new", file);
});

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
    return current !== undefined && countsAsPerson(current, yield* readConfirmed);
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
  const confirmed = yield* readConfirmed;
  const current = rows.find((row) => row.current);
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
      confirmable:
        !counts && CONFIRMABLE_SUBJECTS.has(row.subject) && row.client.deviceType !== "bot",
    };
  });
  // Names, addresses and session ids are the person's: a session that does not count gets the count alone.
  return {
    canConfirm,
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
        const confirmed = readConfirmedAt(config.stateDir);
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
    const rows: ReadonlyArray<AuthClientSession> = yield* auth.listClientSessions(
      session.sessionId,
    );
    const target = rows.find((row) => row.sessionId === input.sessionId);
    if (target === undefined) return yield* refuse("not_found", "That device is no longer paired.");
    if (target.client.deviceType === "bot" || !CONFIRMABLE_SUBJECTS.has(target.subject))
      return yield* refuse(
        "not_confirmable",
        "Only a device paired with a link or T3 Connect can be confirmed; sessions the CLI or an agent holds cannot.",
      );
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const live = new Set(rows.map((row) => row.sessionId as string));
        const ids = new Set([...(yield* readConfirmed)].filter((id) => live.has(id)));
        if (input.confirmed) ids.add(input.sessionId);
        else ids.delete(input.sessionId);
        yield* writeConfirmed(ids);
      }),
    );
    return yield* statesOf(session, auth);
  });

// Banneret Hub: when another server already holds this home, the app connects to it as its local
// server instead of starting a second one, and never stops it. `layer` is the backend pool with
// a primary that either runs the app's own server or stands for that other one.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as NodeSqlite from "node:sqlite";

import { fetchRemoteSessionState } from "@t3tools/client-runtime/authorization";
import {
  AuthAdministrativeClientScopes,
  EnvironmentAuthInvalidError,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopCliShim from "../app/DesktopCliShim.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import type * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { makeDesktopAttachSessionFile } from "./desktopAttachSessionFile.ts";
import { relaunchApp } from "./homeTaken.ts";
import * as ServiceWatch from "./serviceWatch.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-service-attach");

/**
 * How long to wait for a server that holds the home to say where it listens. It does that last,
 * after opening its database, and a large one takes minutes.
 */
const OWNER_RECORD_WAIT = Duration.minutes(3);
const ANSWER_WAIT = Duration.seconds(15);
const WAIT_STEP = Duration.millis(500);
const PROBE_TIMEOUT = Duration.seconds(2);
const CREDENTIAL_TIMEOUT = Duration.seconds(60);
/** The CLI's own start waits for the service manager. */
const START_TIMEOUT = Duration.minutes(3);
/**
 * The only address the app connects to. Any local account can listen on an address the server
 * does not, `[::1]` included, and answer with the environment id, which is public.
 */
const LOOPBACK_HOST = "127.0.0.1";
/** Names this app's fallback pairing, and the session that signing in with it makes. */
const PAIRING_LABEL = "Desktop app on this computer";

/** A server on this machine that holds the app's home and answered on 127.0.0.1. */
export interface AttachTarget {
  readonly pid: number;
  readonly port: number;
  readonly environmentId: string;
  readonly serviceManaged: boolean;
  readonly serverVersion: string;
  readonly httpBaseUrl: URL;
}

export type AttachDecision =
  /** The app now uses the other server; startup carries on. */
  | "attached"
  /** The person was told why, and the app is quitting. */
  | "quit"
  /** Nothing to attach to: startup carries on as upstream's would. */
  | undefined;

type LocalAuth = DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"];

/** Read by the one hook in `DesktopApp` and by `serviceAuth.ts`. The default attaches to nothing. */
class ServiceAttachHook extends Context.Reference<{
  readonly beforeStart: Effect.Effect<AttachDecision>;
  /** Upstream's sign-in, able to replace a one-time credential the server rejects. */
  readonly signIn: (upstream: LocalAuth, bootstrap: LocalAuth["getBearerToken"]) => LocalAuth;
}>("@t3tools/desktop/banneret/ServiceAttachHook", {
  defaultValue: () => ({ beforeStart: Effect.undefined, signIn: (upstream) => upstream }),
}) {}

export const beforeStart = Effect.flatMap(ServiceAttachHook, (hook) => hook.beforeStart);

export const withServiceSignIn = (upstream: LocalAuth, bootstrap: LocalAuth["getBearerToken"]) =>
  Effect.map(ServiceAttachHook, (hook) => hook.signIn(upstream, bootstrap));

const isInvalidCredential = Schema.is(EnvironmentAuthInvalidError);

export class ServiceAttachError extends Schema.TaggedError<ServiceAttachError>()(
  "ServiceAttachError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

const Descriptor = Schema.Struct({
  environmentId: Schema.String,
  serverVersion: Schema.String,
  orchestrationProtocolVersion: Schema.optional(Schema.Number),
});
const decodeDescriptor = Schema.decodeUnknownEffect(Schema.fromJsonString(Descriptor));
const decodeOwnerOrigin = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, origin: Schema.String })),
);
const decodeCredential = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.NonEmptyString })),
);
/** One row of `auth session list --json`. */
const ListedSession = Schema.Struct({
  sessionId: Schema.String,
  subject: Schema.String,
  /** Who signed in. The list calls it `client`, which here would read as an RPC client. */
  device: Schema.Struct({ label: Schema.optional(Schema.String) }),
  issuedAt: Schema.DateTimeUtcFromString,
  lastConnectedAt: Schema.NullOr(Schema.String),
}).pipe(Schema.encodeKeys({ device: "client" }));
const decodeSessions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ListedSession)),
);

/** A one-time pairing this app made because the server offers no desktop bootstrap. */
interface FallbackPairing {
  readonly desktopBootstrapToken: string;
  readonly madeAt: number;
  /** When the first of the pairings this one replaces was made. */
  readonly replacesSince?: number | undefined;
}

type AttachCredential = { readonly desktopBootstrapSecret: string } | FallbackPairing;

type AttachAuth = AttachCredential | { readonly bearerToken: string };

interface Attachment {
  readonly target: AttachTarget;
  readonly auth: AttachAuth;
  readonly watch: ServiceWatch.Watch;
}

/**
 * Wraps the app's own primary backend. In memory only:
 *
 * `attachment` none: the app runs its own server. Set once, by `beforeStart`, and never cleared:
 * going back to an own server relaunches the app.
 */
export const make = Effect.fn("banneret.serviceAttach.make")(function* (
  own: DesktopBackendManager.DesktopBackendInstance,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  const sessionFile = yield* makeDesktopAttachSessionFile;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const state = yield* DesktopState.DesktopState;
  const httpClient = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Scope.Scope;
  const executablePath = yield* HostProcess.ExecutablePath;
  const appContext = yield* Effect.context<
    DesktopEnvironment.DesktopEnvironment | ElectronApp.ElectronApp
  >();
  const ownerContext = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | DesktopEnvironment.DesktopEnvironment
  >();

  const attachment = yield* SubscriptionRef.make(Option.none<Attachment>());
  /** The open dialog with the two choices, at most one. Aborting it closes the box. */
  const offering = yield* Ref.make(Option.none<AbortController>());
  const watching = yield* Ref.make(false);
  const signingIn = yield* Semaphore.make(1);

  const readOwner = DesktopHomeOwner.readLiveHomeOwner().pipe(Effect.provide(ownerContext));

  // The same read `DesktopHomeOwner` makes, without its grace period.
  const isHomeLocked = Effect.sync(() => {
    try {
      const db = new NodeSqlite.DatabaseSync(
        path.join(environment.stateDir, "server-owner.sqlite"),
        { readOnly: true },
      );
      try {
        db.exec("PRAGMA busy_timeout = 0");
        db.prepare("SELECT count(*) FROM sqlite_master").get();
        return false;
      } finally {
        db.close();
      }
    } catch (cause) {
      return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
    }
  });

  /**
   * Asks the recorded port on 127.0.0.1 who it is. A credential is made only for a server that
   * records that address as its own, so it is the one listening there, and that names this
   * home's environment id.
   */
  const probe = Effect.fn("banneret.serviceAttach.probe")(function* (
    owner: DesktopHomeOwner.HomeOwner,
  ) {
    const expected = (yield* fs
      .readFileString(path.join(environment.stateDir, "environment-id"))
      .pipe(
        Effect.mapError(
          (cause) =>
            new ServiceAttachError({ reason: "This home has no environment id yet.", cause }),
        ),
      )).trim();
    const httpBaseUrl = new URL(`http://${LOOPBACK_HOST}:${owner.port}/`);
    const recorded = yield* fs
      .readFileString(path.join(environment.stateDir, "server-runtime.json"))
      .pipe(Effect.flatMap(decodeOwnerOrigin), Effect.option);
    if (
      !Option.exists(
        recorded,
        (record) =>
          record.pid === owner.pid && record.origin === `http://${LOOPBACK_HOST}:${owner.port}`,
      )
    ) {
      return yield* new ServiceAttachError({
        reason: `The server does not listen on ${LOOPBACK_HOST}, port ${owner.port}, the only address this app connects to.`,
      });
    }
    const descriptor = yield* httpClient
      .get(new URL("/.well-known/t3/environment", httpBaseUrl).href)
      .pipe(
        Effect.flatMap((response) => response.text),
        Effect.flatMap(decodeDescriptor),
        Effect.timeout(PROBE_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new ServiceAttachError({
              reason: `The server did not answer on ${LOOPBACK_HOST}, port ${owner.port}.`,
              cause,
            }),
        ),
      );
    if (descriptor.environmentId !== expected) {
      return yield* new ServiceAttachError({
        reason: `A different server answers on port ${owner.port}.`,
      });
    }
    const protocol = descriptor.orchestrationProtocolVersion ?? 1;
    if (protocol !== ORCHESTRATION_PROTOCOL_VERSION) {
      return yield* new ServiceAttachError({
        reason: `The server (version ${descriptor.serverVersion}) speaks protocol ${protocol} and this app speaks protocol ${ORCHESTRATION_PROTOCOL_VERSION}. Update the older one: run \`banneret update\` for the server, or update this app.`,
      });
    }
    return {
      pid: owner.pid,
      port: owner.port,
      environmentId: descriptor.environmentId,
      serviceManaged: owner.serviceManaged === true,
      serverVersion: descriptor.serverVersion,
      httpBaseUrl,
    } satisfies AttachTarget;
  });

  /** Runs one of our own CLI commands. Its output is returned, never logged. */
  const runCli = (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly asNode: boolean;
    readonly timeout: Duration.Duration;
    readonly what: string;
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(input.command, input.args, {
            stdin: "ignore",
            extendEnv: true,
            env: {
              ...(input.asNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
              // Neither may point the command at another state folder, or make it think it
              // runs inside the service.
              VITE_DEV_SERVER_URL: undefined,
              T3_BOOT_SERVICE_UNIT: "",
            },
          }),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        if (exitCode !== 0) {
          return yield* new ServiceAttachError({
            reason: `Could not ${input.what} (exit code ${exitCode}). ${stderr.trim().slice(-600)}`,
          });
        }
        return stdout;
      }),
    ).pipe(
      Effect.timeout(input.timeout),
      Effect.mapError((cause) =>
        cause._tag === "ServiceAttachError"
          ? cause
          : new ServiceAttachError({ reason: `Could not ${input.what}.`, cause }),
      ),
    );

  const bundledCli = (args: ReadonlyArray<string>) => ({
    command: executablePath,
    args: [environment.backendEntryPath, ...args],
    asNode: true,
  });

  /**
   * Runs a command on this home with the running server's own runtime, so a newer app never
   * touches an older server's database; the bundled CLI is the fallback.
   */
  const runServerCli = Effect.fn("banneret.serviceAttach.runServerCli")(function* (
    target: AttachTarget,
    args: ReadonlyArray<string>,
    what: string,
  ) {
    // The version names a folder, so it must be a version and nothing else.
    const runtime = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(target.serverVersion)
      ? path.join(
          environment.baseDir,
          "runtime",
          "versions",
          target.serverVersion,
          environment.platform === "win32" ? "t3.exe" : "t3",
        )
      : undefined;
    const useRuntime =
      runtime !== undefined && (yield* fs.exists(runtime).pipe(Effect.orElseSucceed(() => false)));
    return yield* runCli({
      ...(useRuntime ? { command: runtime, args, asNode: false } : bundledCli(args)),
      timeout: CREDENTIAL_TIMEOUT,
      what,
    });
  });

  /**
   * T3's local pairing: a one-time credential written into this home with the home's own files,
   * which only this OS user can read.
   */
  const mintCredential = Effect.fn("banneret.serviceAttach.mintCredential")(function* (
    target: AttachTarget,
    replacing?: AttachAuth,
  ): Effect.fn.Return<AttachCredential, ServiceAttachError> {
    const desktop = yield* fs
      .readFileString(path.join(environment.stateDir, "desktop", `desktop-attach-${target.pid}`))
      .pipe(Effect.option);
    if (Option.isSome(desktop) && /^[a-f0-9]{64}$/.test(desktop.value))
      return { desktopBootstrapSecret: desktop.value };
    const madeAt = yield* Clock.currentTimeMillis;
    const stdout = yield* runServerCli(
      target,
      [
        "auth",
        "pairing",
        "create",
        "--base-dir",
        environment.baseDir,
        "--ttl",
        "5m",
        "--label",
        PAIRING_LABEL,
        "--json",
        ...AuthAdministrativeClientScopes.flatMap((scope) => ["--scope", scope]),
      ],
      "get a sign-in for this app from the server",
    );
    const decoded = yield* decodeCredential(stdout.slice(stdout.indexOf("{"))).pipe(
      // The cause would quote the output, which holds the credential.
      Effect.mapError(
        // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
        () => new ServiceAttachError({ reason: "The server's sign-in answer was not readable." }),
      ),
    );
    return {
      desktopBootstrapToken: decoded.credential,
      madeAt,
      replacesSince:
        replacing !== undefined && "desktopBootstrapToken" in replacing
          ? (replacing.replacesSince ?? replacing.madeAt)
          : undefined,
    };
  });

  /**
   * A replaced pairing may have been spent by a sign-in whose reply never arrived, which leaves
   * a session that nothing holds. Revokes this app's sessions that were made from `since` up to
   * `before` and never connected. What it cannot remove stays for `banneret device revoke --stale`.
   */
  const revokeLostSessions = Effect.fn("banneret.serviceAttach.revokeLostSessions")(
    function* (target: AttachTarget, since: number, before: number) {
      const location = ["--base-dir", environment.baseDir];
      const stdout = yield* runServerCli(
        target,
        ["auth", "session", "list", ...location, "--json"],
        "list this app's sign-ins",
      );
      const sessions = yield* decodeSessions(stdout.slice(stdout.indexOf("["))).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
          () => new ServiceAttachError({ reason: "The server's sign-in list was not readable." }),
        ),
      );
      for (const session of sessions) {
        const issuedAt = session.issuedAt.epochMilliseconds;
        if (
          session.subject !== "one-time-token" ||
          session.device.label !== PAIRING_LABEL ||
          session.lastConnectedAt !== null ||
          issuedAt < since ||
          issuedAt >= before
        ) {
          continue;
        }
        yield* runServerCli(
          target,
          ["auth", "session", "revoke", session.sessionId, ...location],
          "remove an unused sign-in",
        );
      }
    },
    Effect.catch((error) =>
      logWarning("could not remove an unused sign-in", { reason: error.reason }),
    ),
  );

  /** Retries while the recorded server is still starting. */
  const probeUntilAnswering = Effect.fn("banneret.serviceAttach.probeUntilAnswering")(function* (
    owner: DesktopHomeOwner.HomeOwner,
  ) {
    let waited = Duration.zero;
    while (true) {
      const result = yield* Effect.result(probe(owner));
      if (result._tag === "Success") return result.success;
      if (Duration.isGreaterThanOrEqualTo(waited, ANSWER_WAIT)) return yield* result.failure;
      yield* Effect.sleep(WAIT_STEP);
      waited = Duration.sum(waited, WAIT_STEP);
    }
  });

  /** A server takes the lock before it writes where it listens. */
  const awaitOwnerRecord = Effect.gen(function* () {
    let waited = Duration.zero;
    while (true) {
      if (!(yield* isHomeLocked)) return { free: true, owner: Option.none() } as const;
      const owner = yield* readOwner;
      if (Option.isSome(owner) || Duration.isGreaterThanOrEqualTo(waited, OWNER_RECORD_WAIT)) {
        return { free: false, owner } as const;
      }
      yield* Effect.sleep(WAIT_STEP);
      waited = Duration.sum(waited, WAIT_STEP);
    }
  });

  const checkSession = (target: AttachTarget, bearerToken: string) =>
    fetchRemoteSessionState({
      httpBaseUrl: target.httpBaseUrl.href,
      bearerToken,
      timeoutMs: Duration.toMillis(PROBE_TIMEOUT),
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.map((session) => session.authenticated),
    );

  const restoreAuth = Effect.fnUntraced(function* (target: AttachTarget) {
    const saved = yield* sessionFile.read;
    if (Option.isSome(saved) && saved.value.environmentId === target.environmentId) {
      const { bearerToken } = saved.value;
      const accepted = yield* checkSession(target, bearerToken).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
          () => new ServiceAttachError({ reason: "Could not check this app's saved sign-in." }),
        ),
      );
      if (accepted) return { bearerToken };
    }
    return yield* mintCredential(target);
  });

  const attach = Effect.fn("banneret.serviceAttach.attach")(function* (target: AttachTarget) {
    const auth = yield* restoreAuth(target);
    // The terminal command points into the app, and an update may have moved it.
    yield* DesktopCliShim.install.pipe(
      Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
      Effect.provideService(FileSystem.FileSystem, fs),
    );
    yield* SubscriptionRef.set(
      attachment,
      Option.some({ target, auth, watch: ServiceWatch.connected }),
    );
    yield* logInfo("using the server that holds this home", {
      pid: target.pid,
      port: target.port,
      version: target.serverVersion,
      serviceManaged: target.serviceManaged,
    });
    return "attached" as const;
  });

  const quit = Effect.fn("banneret.serviceAttach.quit")(function* () {
    yield* electronApp.quit;
    return "quit" as const;
  });

  const refuse = Effect.fn("banneret.serviceAttach.refuse")(function* (error: ServiceAttachError) {
    yield* logWarning("could not use the server that holds this home", { reason: error.reason });
    yield* dialog.showErrorBox(
      "Banneret Hub could not use the server on this computer",
      `${error.reason}\n\nRun \`banneret service status\` in a terminal. To run the server inside the app instead, stop the other server (for the background service: \`banneret service stop\`), then open Banneret Hub again.`,
    );
    return yield* quit();
  });

  const decide = Effect.gen(function* () {
    const current = yield* settings.get;
    // A WSL-only primary does not use this home, and a dev app runs its own server.
    if ((current.wslOnly && current.wslBackendEnabled) || environment.isDevelopment) {
      return undefined;
    }
    if (!(yield* isHomeLocked)) return undefined;
    let owner = yield* readOwner;
    const isService = () => Option.isSome(owner) && owner.value.serviceManaged === true;
    if (!isService()) {
      // A quitting app's own server holds the home for a moment; a service never is one.
      if (yield* DesktopHomeOwner.awaitHomeOwnershipRelease().pipe(Effect.provide(ownerContext))) {
        return undefined;
      }
      const waited = yield* awaitOwnerRecord;
      if (waited.free) return undefined;
      owner = waited.owner;
    }
    if (Option.isNone(owner)) return undefined;
    const answering = yield* Effect.result(probeUntilAnswering(owner.value));
    if (isService()) {
      if (answering._tag === "Failure") return yield* refuse(answering.failure);
      return yield* attach(answering.success).pipe(Effect.catch(refuse));
    }
    // Some other server: today's message, with a way in when it answers here.
    if (answering._tag === "Failure") return undefined;
    const answer = yield* dialog
      .showMessageBox({
        type: "warning",
        title: "Banneret Hub",
        message: "This Banneret Hub home is in use",
        detail: `${DesktopHomeOwner.homeOwnedMessage(owner)}\n\nOr connect to it: this app then uses that server and starts none of its own.`,
        buttons: ["Connect to it", "Quit"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      .pipe(Effect.option);
    // Without a dialog, upstream's error box still explains why the app quits.
    if (Option.isNone(answer)) return undefined;
    if (answer.value.response !== 0) return yield* quit();
    return yield* attach(answering.success).pipe(Effect.catch(refuse));
  });

  const isConnected = (value: Attachment) => value.watch._tag === "Connected";

  const observeHome = Effect.fn("banneret.serviceAttach.observeHome")(function* (
    current: Attachment,
  ) {
    if (!(yield* isHomeLocked)) return { _tag: "Free" } as const;
    const owner = yield* readOwner;
    if (Option.isNone(owner)) return { _tag: "Held" } as const;
    const { target } = current;
    // While connected, the same process on the same port is not asked again. After a
    // disconnect only an answer counts: a leftover record may name the old server.
    if (
      isConnected(current) &&
      owner.value.pid === target.pid &&
      owner.value.port === target.port
    ) {
      return { _tag: "Answering", target } as const;
    }
    return yield* probe(owner.value).pipe(
      Effect.map((next) => ({ _tag: "Answering", target: next }) as const),
      Effect.orElseSucceed(() => ({ _tag: "Held" }) as const),
    );
  });

  const updateAttachment = (update: (current: Attachment) => Attachment) =>
    SubscriptionRef.update(attachment, Option.map(update));

  /**
   * Replaces the attachment's credential, only while the server that holds the home still
   * answers at the address the app uses. False leaves it as it was.
   */
  const renewCredential = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(attachment);
    if (Option.isNone(current) || !(yield* isHomeLocked)) return false;
    const owner = yield* readOwner;
    if (Option.isNone(owner) || owner.value.port !== current.value.target.port) return false;
    return yield* probe(owner.value).pipe(
      Effect.flatMap((target) =>
        target.environmentId === current.value.target.environmentId
          ? mintCredential(target, current.value.auth).pipe(
              Effect.flatMap((auth) =>
                updateAttachment((value) => ({ ...value, auth })).pipe(Effect.as(true)),
              ),
            )
          : Effect.succeed(false),
      ),
      Effect.catch((error) =>
        logWarning("could not renew this app's sign-in", { reason: error.message }).pipe(
          Effect.as(false),
        ),
      ),
    );
  });

  /**
   * The credential works once. If the server spent it and the reply was lost, or it expired
   * unused, upstream's exchange is rejected: one new credential, one more try. A later call
   * does the same, so the app does not stay signed out. The app's own server is left alone.
   */
  const signIn = (upstream: LocalAuth, bootstrap: LocalAuth["getBearerToken"]): LocalAuth => ({
    getBearerToken: signingIn.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(attachment);
        if (Option.isNone(current)) return yield* upstream.getBearerToken;
        if ("bearerToken" in current.value.auth) return current.value.auth.bearerToken;
        /** The credential the sign-in that succeeds starts with. */
        let used: AttachAuth = current.value.auth;
        const bearerToken = yield* bootstrap.pipe(
          Effect.catch(
            Effect.fnUntraced(function* (error) {
              const rejected =
                error._tag === "DesktopLocalEnvironmentAuthSessionBootstrapError" &&
                isInvalidCredential(error.cause) &&
                error.cause.reason === "invalid_credential";
              if (!rejected || !(yield* renewCredential)) return yield* error;
              const renewed = yield* SubscriptionRef.get(attachment);
              if (Option.isSome(renewed)) used = renewed.value.auth;
              return yield* bootstrap;
            }),
          ),
        );
        const latest = yield* SubscriptionRef.get(attachment);
        yield* updateAttachment((value) => ({ ...value, auth: { bearerToken } }));
        yield* sessionFile.write({
          environmentId: current.value.target.environmentId,
          bearerToken,
        });
        // Only when the credential did not change during the exchange, so that the session just
        // made is certainly newer than the last pairing and is not one of those removed.
        if (
          Option.isSome(latest) &&
          latest.value.auth === used &&
          "desktopBootstrapToken" in used &&
          used.replacesSince !== undefined
        ) {
          yield* revokeLostSessions(latest.value.target, used.replacesSince, used.madeAt).pipe(
            Effect.forkIn(scope),
          );
        }
        return bearerToken;
      }),
    ),
  });

  /** Each choice checks the home again first: the dialog may have been open for a long time. */
  const carryOut = Effect.fn("banneret.serviceAttach.carryOut")(function* (
    choice: ServiceWatch.OfferChoice,
  ) {
    const current = yield* SubscriptionRef.get(attachment);
    if (Option.isNone(current)) return;
    const observation = yield* observeHome(current.value);
    if (choice === "start-service" && observation._tag === "Free") {
      yield* runCli({
        ...bundledCli(["service", "start", "--base-dir", environment.baseDir]),
        timeout: START_TIMEOUT,
        what: "start the background service",
      }).pipe(
        Effect.catch((error) =>
          dialog.showErrorBox("Banneret Hub could not start the service", error.reason),
        ),
      );
    }
    if (choice === "run-in-app") {
      // Never a second server on an owned home; the monitor reconnects to this one.
      if (observation._tag === "Free") return yield* relaunchApp.pipe(Effect.provide(appContext));
      yield* logInfo("a server holds the home again, so the app starts none");
    }
    const now = yield* Clock.currentTimeMillis;
    yield* updateAttachment((value) => ({
      ...value,
      watch: ServiceWatch.afterChoice(value.watch, choice, now),
    }));
  });

  const offerChoices = Effect.fn("banneret.serviceAttach.offerChoices")(function* (
    target: AttachTarget,
    signal: AbortSignal,
  ) {
    const owner = yield* electronWindow.currentMainOrFirst;
    const answer = yield* dialog.showMessageBox(
      {
        type: "warning",
        title: "Banneret Hub",
        message: target.serviceManaged
          ? "The background service stopped"
          : "The server this app was using stopped",
        // The window's banner says it is reconnecting at the same time; this must agree.
        detail:
          "Banneret Hub keeps trying to reconnect to this computer, and does so by itself if the server comes back.",
        buttons: ["Start the service", "Run a server in the app", "Keep waiting"],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        // Electron cannot close a box on macOS that has no window to belong to.
        signal,
      },
      Option.getOrUndefined(owner),
    );
    // Closed because the server came back, so whatever it answers is not a choice.
    if (signal.aborted) return;
    const choices = ["start-service", "run-in-app", "keep-waiting"] as const;
    yield* carryOut(choices[answer.response] ?? "keep-waiting");
  });

  const announceReady = (target: AttachTarget) =>
    desktopWindow.handleBackendReady(target.httpBaseUrl).pipe(
      Effect.andThen(SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" })),
      Effect.catch((error) =>
        logWarning("failed to open the main window", { error: error.message }),
      ),
    );

  const poll = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(attachment);
    if (Option.isNone(current) || (yield* Ref.get(state.quitting))) return;
    const { target, auth } = current.value;
    const observation = yield* observeHome(current.value);
    const next = observation._tag === "Answering" ? observation.target : target;
    const moved = next.port !== target.port;
    const cameBack =
      observation._tag === "Answering" &&
      (!isConnected(current.value) || next.pid !== target.pid || moved);
    // A server that came back without the app's session may never have received the last
    // credential. A new one is made before the watch says connected, so whoever waits for that
    // reads it.
    let replacement: AttachCredential | undefined;
    if (cameBack) {
      const accepted =
        "bearerToken" in auth && next.environmentId === target.environmentId
          ? yield* checkSession(next, auth.bearerToken).pipe(Effect.option)
          : Option.some(false);
      if (Option.isNone(accepted)) return;
      if (!accepted.value) {
        const renewed = yield* mintCredential(next, auth).pipe(Effect.option);
        if (Option.isNone(renewed)) return;
        replacement = renewed.value;
      }
    }
    const now = yield* Clock.currentTimeMillis;
    // One atomic step: a choice made while the home was being read is not overwritten.
    const step = yield* SubscriptionRef.modify(attachment, (latest) => {
      const value = Option.getOrElse(latest, () => current.value);
      const result = ServiceWatch.observe(value.watch, observation, now);
      return [
        result,
        Option.some({
          target: next,
          auth:
            value.auth === auth || next.environmentId !== target.environmentId
              ? (replacement ?? value.auth)
              : value.auth,
          watch: result.watch,
        }),
      ];
    });
    if (step.action === "disconnect") {
      yield* logWarning("the server this app uses stopped answering");
      yield* desktopWindow.handleBackendNotReady;
    }
    if (cameBack) {
      // A box that still says the server stopped would contradict the reconnected window.
      const box = yield* Ref.get(offering);
      if (Option.isSome(box)) yield* Effect.sync(() => box.value.abort());
      yield* logInfo("reconnected to the server on this home", { port: next.port });
      yield* announceReady(next);
      // The window read the old address when it loaded.
      if (moved || ("bearerToken" in auth && replacement !== undefined))
        yield* desktopWindow.runMainContentsCommand("reload");
    }
    if (step.action === "offer" && Option.isNone(yield* Ref.get(offering))) {
      const box = yield* Effect.sync(() => new AbortController());
      yield* Ref.set(offering, Option.some(box));
      yield* offerChoices(next, box.signal).pipe(
        Effect.catch((error) => logWarning("could not offer the choices", { error })),
        Effect.ensuring(Ref.set(offering, Option.none())),
        Effect.forkIn(scope),
      );
    }
  });

  const startWatching = Effect.gen(function* () {
    if (yield* Ref.getAndSet(watching, true)) return;
    yield* Effect.sleep(Duration.millis(ServiceWatch.WATCH_POLL_MS)).pipe(
      Effect.andThen(poll),
      // Not `catchCause`: closing the app interrupts this loop.
      Effect.catchDefect((defect) => logWarning("could not check the server", { defect })),
      Effect.forever,
      Effect.forkIn(scope),
    );
  });

  const attachedConfig = Effect.fnUntraced(function* (value: Attachment) {
    const credential = value.auth;
    const token =
      "desktopBootstrapSecret" in credential
        ? yield* currentDesktopBootstrapToken(
            credential.desktopBootstrapSecret,
            yield* Clock.currentTimeMillis,
          ).pipe(Effect.provide(NodeCrypto.layer))
        : "desktopBootstrapToken" in credential
          ? credential.desktopBootstrapToken
          : "";
    return {
      executablePath,
      entryPath: environment.backendEntryPath,
      cwd: environment.backendCwd,
      // Nothing is ever spawned from this.
      args: [],
      env: {},
      extendEnv: true,
      bootstrap: {
        mode: "desktop",
        noBrowser: true,
        port: value.target.port,
        t3Home: environment.baseDir,
        host: "127.0.0.1",
        desktopBootstrapToken: token,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      bootstrapDelivery: "fd3",
      httpBaseUrl: value.target.httpBaseUrl,
      captureOutput: false,
      preflightFailure: Option.none(),
    } satisfies DesktopBackendManager.DesktopBackendStartConfig;
  });

  const whenAttached = <A, E, R>(
    attached: (value: Attachment) => Effect.Effect<A, E, R>,
    otherwise: Effect.Effect<A, E, R>,
  ) =>
    Effect.flatMap(
      SubscriptionRef.get(attachment),
      Option.match({ onNone: () => otherwise, onSome: attached }),
    );

  const primary: DesktopBackendManager.DesktopBackendInstance = {
    id: own.id,
    label: own.label,
    start: whenAttached(
      (value) => announceReady(value.target).pipe(Effect.andThen(startWatching)),
      own.start,
    ),
    // The server is not the app's to stop: quitting, updating and restarting leave it running.
    stop: (options) => whenAttached(() => Effect.void, own.stop(options)),
    currentConfig: whenAttached(
      (value) => attachedConfig(value).pipe(Effect.asSome),
      own.currentConfig,
    ),
    snapshot: whenAttached(
      (value) =>
        Effect.succeed({
          desiredRunning: true,
          ready: isConnected(value),
          // The app did not start it, so nothing here may signal it.
          activePid: Option.none<number>(),
          restartAttempt: 0,
          restartScheduled: false,
        }),
      own.snapshot,
    ),
    waitForReady: (timeout) =>
      whenAttached(
        () =>
          SubscriptionRef.changes(attachment).pipe(
            Stream.filter((value) => Option.exists(value, isConnected)),
            Stream.runHead,
            Effect.timeoutOption(timeout),
            Effect.map(Option.isSome),
          ),
        own.waitForReady(timeout),
      ),
  };

  return {
    primary,
    hook: {
      beforeStart: decide.pipe(Effect.withSpan("banneret.serviceAttach.beforeStart")),
      signIn,
    },
    poll,
    attachment: SubscriptionRef.get(attachment),
  };
});

/** Upstream's backend pool, with the primary above. `main.ts` uses it in the pool's place. */
export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const own = yield* pool.primary;
    const service = yield* make(own);
    const swap = (instance: DesktopBackendManager.DesktopBackendInstance) =>
      instance.id === own.id ? service.primary : instance;
    return Context.make(
      DesktopBackendPool.DesktopBackendPool,
      DesktopBackendPool.DesktopBackendPool.of({
        ...pool,
        get: Effect.fnUntraced(function* (id) {
          return Option.map(yield* pool.get(id), swap);
        }),
        list: pool.list.pipe(Effect.map((instances) => instances.map(swap))),
        primary: Effect.succeed(service.primary),
      }),
    ).pipe(Context.add(ServiceAttachHook, service.hook));
  }),
).pipe(Layer.provide(DesktopBackendPool.layer));

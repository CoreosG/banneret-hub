// @effect-diagnostics nodeBuiltinImport:off - Holds the real ownership lock a running server holds.
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Electron from "electron";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { relaunchToAttach } from "./homeTaken.ts";
import * as ServiceAttach from "./serviceAttach.ts";
import * as ServiceAuth from "./serviceAuth.ts";
import { WATCH_POLL_MS } from "./serviceWatch.ts";

const ENVIRONMENT_ID = "env-this-home";
const CREDENTIAL = "ONE-TIME-CREDENTIAL";

interface ListedSession {
  readonly sessionId: string;
  readonly subject: string;
  readonly client: { readonly label: string };
  readonly issuedAt: string;
  readonly lastConnectedAt: string | null;
}

/** A session made from this app's pairing that never connected. */
const listedSession = (
  sessionId: string,
  issuedAt: number,
  lastConnectedAt: string | null = null,
): ListedSession => ({
  sessionId,
  subject: "one-time-token",
  client: { label: "Desktop app on this computer" },
  issuedAt: DateTime.formatIso(DateTime.makeUnsafe(issuedAt)),
  lastConnectedAt,
});

const pairingCount = (runs: ReadonlyArray<{ args: ReadonlyArray<string> }>) =>
  runs.filter((run) => run.args.includes("pairing")).length;

interface Options {
  readonly settings?: Partial<DesktopAppSettings.DesktopSettings>;
  /**
   * Message box answers in order. "never" leaves the box open, "later" waits for
   * `harness.click`, "fail" cannot show it.
   */
  readonly answers?: ReadonlyArray<number | "never" | "later" | "fail">;
}

/** Everything the attach touches: a real home and real lock, and fakes at Electron's edges. */
const withHarness = <A, E>(
  options: Options,
  run: (harness: Harness) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "bn-attach-" });
    const userdata = `${home}/userdata`;
    yield* fs.makeDirectory(userdata, { recursive: true });
    yield* fs.writeFileString(`${userdata}/environment-id`, `${ENVIRONMENT_ID}\n`);

    /** What answers at each `host:port`. */
    const servers = new Map<
      string,
      { environmentId: string; serverVersion: string; protocol: number }
    >();
    /** The home's server and the sign-ins it knows. A one-time credential is spent by its use. */
    const signIns = {
      exchanged: [] as Array<string>,
      spent: new Set<string>(),
      sessions: new Set<string>(),
      /** The same sessions as the server's own list gives them. */
      listed: [] as Array<ListedSession>,
      /** How many replies to a successful exchange never arrive. */
      lostReplies: 0,
      rejectAll: false,
      unavailableSessionChecks: 0,
    };
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const http = HttpClient.make((request, url) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) => {
        const authorization = request.headers["authorization"];
        requests.push({ url: url.href, authorization });
        const reply = (body: unknown, status = 200) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
        if (url.pathname === "/oauth/token") {
          const body = request.body as { readonly body: Uint8Array };
          const credential = new URLSearchParams(new TextDecoder().decode(body.body)).get(
            "subject_token",
          )!;
          signIns.exchanged.push(credential);
          if (signIns.rejectAll || signIns.spent.has(credential)) {
            return reply(
              {
                _tag: "EnvironmentAuthInvalidError",
                code: "auth_invalid",
                reason: "invalid_credential",
                traceId: "trace",
              },
              401,
            );
          }
          signIns.spent.add(credential);
          signIns.sessions.add(`access-${credential}`);
          signIns.listed.push(listedSession(`access-${credential}`, now));
          if (signIns.lostReplies > 0) {
            signIns.lostReplies--;
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request }),
              }),
            );
          }
          return reply({
            access_token: `access-${credential}`,
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "orchestration:read",
          });
        }
        if (url.pathname === "/api/auth/session") {
          if (signIns.unavailableSessionChecks > 0) {
            signIns.unavailableSessionChecks--;
            return reply({}, 503);
          }
          return reply({
            authenticated: signIns.sessions.has(authorization?.replace("Bearer ", "") ?? ""),
            auth: {
              policy: "loopback-browser",
              bootstrapMethods: ["one-time-token"],
              sessionMethods: ["bearer-access-token"],
              sessionCookieName: "session",
            },
          });
        }
        const server = servers.get(url.host);
        return server === undefined
          ? reply({}, 503)
          : reply({
              environmentId: server.environmentId,
              serverVersion: server.serverVersion,
              orchestrationProtocolVersion: server.protocol,
            });
      }),
    );

    const cli = {
      runs: [] as Array<{ command: string; args: ReadonlyArray<string>; env: unknown }>,
      exitCode: 0,
    };
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        const spawned = command as unknown as {
          command: string;
          args: ReadonlyArray<string>;
          options: { env: unknown };
        };
        cli.runs.push({
          command: spawned.command,
          args: spawned.args,
          env: spawned.options.env,
        });
        const session = spawned.args.indexOf("session");
        const verb = session === -1 ? undefined : spawned.args[session + 1];
        if (verb === "revoke") {
          const id = spawned.args[session + 2]!;
          signIns.sessions.delete(id);
          signIns.listed = signIns.listed.filter((listed) => listed.sessionId !== id);
        }
        const stdout = spawned.args.includes("pairing")
          ? JSON.stringify(
              { id: "1", credential: `${CREDENTIAL}-${pairingCount(cli.runs)}` },
              null,
              2,
            )
          : verb === "list"
            ? JSON.stringify(signIns.listed, null, 2)
            : "";
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(cli.exitCode)),
          exitStatus: Effect.succeed({
            _tag: "Exited" as const,
            code: ChildProcessSpawner.ExitCode(cli.exitCode),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(cli.exitCode === 0 ? stdout : "")),
          stderr:
            cli.exitCode === 0
              ? Stream.empty
              : Stream.make(new TextEncoder().encode("the command said why")),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );

    const events: Array<string> = [];
    const boxes: Array<{ message: string; buttons: ReadonlyArray<string>; detail: string }> = [];
    const errorBoxes: Array<string> = [];
    /** The messages of the boxes the app closed itself. */
    const closedBoxes: Array<string> = [];
    const answers = [...(options.answers ?? [])];
    const record = (event: string) => Effect.sync(() => void events.push(event));
    let pendingClick: ((response: number) => void) | undefined;
    const click = (response: number) => pendingClick!(response);

    const ownEvents: Array<string> = [];
    const own: DesktopBackendManager.DesktopBackendInstance = {
      id: DesktopBackendManager.PRIMARY_INSTANCE_ID,
      label: Effect.succeed("This computer"),
      start: Effect.sync(() => void ownEvents.push("start")),
      stop: () => Effect.sync(() => void ownEvents.push("stop")),
      currentConfig: Effect.succeedNone,
      snapshot: Effect.succeed({
        desiredRunning: false,
        ready: false,
        activePid: Option.none(),
        restartAttempt: 0,
        restartScheduled: false,
      }),
      waitForReady: () => Effect.succeed(false),
    };

    const state = {
      quitting: yield* Ref.make(false),
      primaryBackendStartup: yield* SubscriptionRef.make({ _tag: "Starting" }),
    };

    const environmentLayer = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: home,
      platform: "linux",
      processArch: "x64",
      appVersion: "0.0.0",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
      ),
    );

    const dependencies = Layer.mergeAll(
      environmentLayer,
      Layer.succeed(HttpClient.HttpClient, http),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(HostProcess.ExecutablePath, "/app/electron"),
      Layer.succeed(HostProcess.Arguments, ["/app/electron", "--flag", "t3code://pair/x"]),
      Layer.mock(DesktopAppSettings.DesktopAppSettings, {
        get: Effect.succeed({
          wslOnly: false,
          wslBackendEnabled: false,
          ...options.settings,
        } as DesktopAppSettings.DesktopSettings),
      }),
      Layer.mock(ElectronDialog.ElectronDialog, {
        showMessageBox: (box) =>
          Effect.suspend(() => {
            boxes.push({
              message: box.message,
              buttons: box.buttons ?? [],
              detail: box.detail ?? "",
            });
            const answer = answers.shift() ?? "never";
            if (answer === "never" || answer === "later") {
              return Effect.callback<Electron.MessageBoxReturnValue>((resume) => {
                const respond = (response: number) =>
                  resume(Effect.succeed({ response, checkboxChecked: false }));
                if (answer === "later") pendingClick = respond;
                // Electron answers an aborted box as if it was cancelled.
                box.signal?.addEventListener("abort", () => {
                  closedBoxes.push(box.message);
                  respond(box.cancelId ?? 0);
                });
              });
            }
            if (answer === "fail") return Effect.fail({ _tag: "NoDialog" } as never);
            return Effect.succeed({ response: answer, checkboxChecked: false });
          }),
        showErrorBox: (title, content) =>
          Effect.sync(() => void errorBoxes.push(`${title}\n${content}`)),
      }),
      Layer.mock(ElectronApp.ElectronApp, {
        quit: record("quit"),
        relaunch: (relaunch) => record(`relaunch ${relaunch.args?.join(" ")}`),
      }),
      Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
      Layer.mock(DesktopWindow.DesktopWindow, {
        handleBackendReady: (url) => record(`ready ${url.href}`),
        handleBackendNotReady: record("not-ready"),
        runMainContentsCommand: (command) => record(command),
      }),
      Layer.succeed(
        DesktopState.DesktopState,
        state as unknown as DesktopState.DesktopState["Service"],
      ),
    );

    let lock: NodeSqlite.DatabaseSync | undefined;
    const release = () => {
      lock?.close();
      lock = undefined;
    };
    yield* Effect.addFinalizer(() => Effect.sync(release));

    /** A server takes the home: the lock, then (unless `record` is false) its runtime record. */
    const serve = Effect.fn("test.serve")(function* (server: {
      port: number;
      serviceManaged?: boolean;
      version?: string;
      environmentId?: string;
      protocol?: number;
      record?: boolean;
      answers?: boolean;
      /** The only address that answers. */
      answersOn?: string;
      /** The address the server records as its own. */
      origin?: string;
    }) {
      if (lock === undefined) {
        lock = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        lock.exec("BEGIN EXCLUSIVE");
      }
      const version = server.version ?? "1.2.3";
      if (server.record !== false) {
        yield* fs.writeFileString(
          `${userdata}/server-runtime.json`,
          JSON.stringify({
            version: 1,
            pid: process.pid,
            port: server.port,
            origin: server.origin ?? `http://127.0.0.1:${server.port}`,
            startedAt: "2026-12-01T00:00:00.000Z",
            serverVersion: version,
            ...(server.serviceManaged === false ? {} : { serviceManaged: true }),
          }),
        );
      }
      if (server.answers !== false) {
        servers.set(`${server.answersOn ?? "127.0.0.1"}:${server.port}`, {
          environmentId: server.environmentId ?? ENVIRONMENT_ID,
          serverVersion: version,
          protocol: server.protocol ?? ORCHESTRATION_PROTOCOL_VERSION,
        });
      }
    });
    const stopServer = () => {
      release();
      servers.clear();
    };

    return yield* Effect.gen(function* () {
      const attach = yield* ServiceAttach.make(own);
      return yield* run({
        dependencies: dependencies.pipe(Layer.orDie),
        home,
        attach,
        serve,
        stopServer,
        events,
        ownEvents,
        boxes,
        errorBoxes,
        closedBoxes,
        requests,
        signIns,
        cli,
        click,
      });
    }).pipe(Effect.provide(dependencies));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

type HarnessServices =
  | DesktopEnvironment.DesktopEnvironment
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner
  | DesktopAppSettings.DesktopAppSettings
  | ElectronDialog.ElectronDialog
  | ElectronApp.ElectronApp
  | ElectronWindow.ElectronWindow
  | DesktopWindow.DesktopWindow
  | DesktopState.DesktopState;

interface Harness {
  readonly dependencies: Layer.Layer<HarnessServices>;
  readonly home: string;
  readonly attach: Effect.Success<ReturnType<typeof ServiceAttach.make>>;
  readonly serve: (server: {
    port: number;
    serviceManaged?: boolean;
    version?: string;
    environmentId?: string;
    protocol?: number;
    record?: boolean;
    answers?: boolean;
    answersOn?: string;
    origin?: string;
  }) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>;
  readonly stopServer: () => void;
  readonly events: Array<string>;
  readonly ownEvents: Array<string>;
  readonly boxes: Array<{ message: string; buttons: ReadonlyArray<string>; detail: string }>;
  readonly errorBoxes: Array<string>;
  readonly closedBoxes: Array<string>;
  readonly requests: Array<{ url: string; authorization: string | undefined }>;
  readonly signIns: {
    exchanged: Array<string>;
    spent: Set<string>;
    sessions: Set<string>;
    listed: Array<ListedSession>;
    lostReplies: number;
    rejectAll: boolean;
    unavailableSessionChecks: number;
  };
  readonly cli: {
    runs: Array<{ command: string; args: ReadonlyArray<string>; env: unknown }>;
    exitCode: number;
  };
  readonly click: (response: number) => void;
}

/**
 * One real file read: lets the attach's own file and database reads finish while the test clock
 * moves its waits along.
 */
const turn = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.exists("/")).pipe(Effect.ignore);

const drive = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    while (fiber.pollUnsafe() === undefined) {
      for (let index = 0; index < 5; index++) yield* turn;
      yield* TestClock.adjust("250 millis");
    }
    return yield* Fiber.join(fiber);
  });

const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let index = 0; index < 2_000 && !done(); index++) yield* turn;
    assert.isTrue(done(), "the expected step never happened");
  });

const settle = Effect.gen(function* () {
  for (let index = 0; index < 100; index++) yield* turn;
});

/**
 * Lets the watch that `start` began run `times` polls. Nothing else calls `poll`: two at once
 * never happens in the app.
 */
const pollTimes = (times: number) =>
  Effect.gen(function* () {
    for (let index = 0; index < times; index++) {
      yield* settle;
      yield* TestClock.adjust(Duration.millis(WATCH_POLL_MS));
    }
    yield* settle;
  });

/** Lets the real watch run until a box appears or `limit` seconds pass. Returns the seconds. */
const secondsUntilBox = (harness: Harness, limit: number) =>
  Effect.gen(function* () {
    const before = harness.boxes.length;
    let seconds = 0;
    while (seconds < limit && harness.boxes.length === before) {
      yield* TestClock.adjust("1 second");
      yield* settle;
      seconds++;
    }
    return seconds;
  });

const pairingRuns = (harness: Harness) =>
  harness.cli.runs.filter((run) => run.args.includes("pairing"));
const startRuns = (harness: Harness) =>
  harness.cli.runs.filter((run) => run.args.includes("start"));

/** Neither a credential nor a token was made for, or sent to, anything but 127.0.0.1. */
const assertOnlyIpv4Loopback = (harness: Harness) => {
  for (const request of harness.requests) {
    assert.equal(new URL(request.url).hostname, "127.0.0.1", request.url);
  }
};

/** The pool and the sign-in as `main.ts` composes them: the pool layer is provided into both. */
const composedApp = (harness: Harness) =>
  ServiceAuth.layer.pipe(
    Layer.provideMerge(
      ServiceAttach.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            // First, so the fakes below win over the real process spawner.
            NodeServices.layer,
            NodeCrypto.layerMac,
            NetService.layer,
            harness.dependencies,
            Layer.mock(DesktopBackendConfiguration.DesktopBackendConfiguration, {
              resolvePrimaryLabel: Effect.succeed("This computer"),
            }),
            Layer.mock(DesktopObservability.DesktopBackendOutputLogFactory, {
              forInstance: () => Effect.succeed({} as never),
            }),
            Layer.mock(DesktopTelemetryPublisher.DesktopTelemetryPublisher, {
              encoded: Stream.empty,
            }),
            DesktopBrowserHost.layer,
            Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
          ),
        ),
      ),
    ),
  );

/** What the pool does when the app's own server finds the home owned. */
const relaunchOnce = (harness: Harness) =>
  relaunchToAttach.pipe(Effect.provide(Layer.merge(NodeServices.layer, harness.dependencies)));

/** The app started against a running service, ready to sign in. */
const signingInToService = <A, E, R>(
  harness: Harness,
  run: (
    auth: DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"],
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    yield* harness.serve({ port: 3793 });
    return yield* Effect.gen(function* () {
      assert.equal(yield* drive(ServiceAttach.beforeStart), "attached");
      const pool = yield* DesktopBackendPool.DesktopBackendPool;
      yield* drive((yield* pool.primary).start);
      return yield* run(yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth);
    }).pipe(Effect.provide(composedApp(harness)));
  });

/** A running service, attached the way startup does it. */
const attachedToService = (harness: Harness) =>
  Effect.gen(function* () {
    yield* harness.serve({ port: 3793 });
    assert.equal(yield* drive(harness.attach.hook.beforeStart), "attached");
    yield* drive(harness.attach.primary.start);
  });

describe("the desktop app and a running background service", () => {
  it.effect(
    "uses the running service's rotating desktop bootstrap instead of making a pairing",
    () =>
      withHarness({}, (harness) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* harness.serve({ port: 3793 });
          const directory = `${harness.home}/userdata/desktop`;
          yield* fs.makeDirectory(directory);
          const secret = "d".repeat(64);
          yield* fs.writeFileString(`${directory}/desktop-attach-${process.pid}`, secret);
          assert.equal(yield* harness.attach.hook.beforeStart, "attached");
          const config = Option.getOrThrow(yield* harness.attach.primary.currentConfig);
          assert.match(config.bootstrap.desktopBootstrapToken, /^[a-f0-9]{64}$/);
          assert.notEqual(config.bootstrap.desktopBootstrapToken, secret);
          yield* TestClock.adjust("12 hours");
          const next = Option.getOrThrow(yield* harness.attach.primary.currentConfig);
          assert.notEqual(
            next.bootstrap.desktopBootstrapToken,
            config.bootstrap.desktopBootstrapToken,
          );
          assert.deepEqual(harness.cli.runs, []);
        }),
      ),
  );

  it.effect("attaches at once, and never starts, stops or signals a server", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793 });
        // No clock movement: attaching to a service waits for no release grace.
        assert.equal(yield* harness.attach.hook.beforeStart, "attached");
        const { primary } = harness.attach;
        yield* primary.start;
        yield* primary.start;
        yield* primary.stop();
        yield* primary.start;

        assert.deepEqual(harness.ownEvents, [], "a second server would have been started");
        const config = Option.getOrThrow(yield* primary.currentConfig);
        assert.equal(config.httpBaseUrl.href, "http://127.0.0.1:3793/");
        assert.equal(config.bootstrap.desktopBootstrapToken, `${CREDENTIAL}-1`);
        assert.isUndefined(config.bootstrap.desktopBootstrapSecret);
        const snapshot = yield* primary.snapshot;
        assert.isTrue(snapshot.ready);
        assert.isTrue(Option.isNone(snapshot.activePid));
        assert.isTrue(yield* primary.waitForReady(Duration.seconds(1)));
        assert.include(harness.events, "ready http://127.0.0.1:3793/");
        assert.notInclude(harness.events, "quit");
        assert.deepEqual(harness.boxes, []);
        assert.deepEqual(harness.errorBoxes, []);
        assert.equal(startRuns(harness).length, 0);
      }),
    ),
  );

  it.effect("gets a one-time credential from the home with administrative access", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793 });
        yield* harness.attach.hook.beforeStart;
        const run = pairingRuns(harness)[0]!;
        // No installed runtime of that version here, so the app's own CLI writes it.
        assert.equal(run.command, "/app/electron");
        assert.include(run.args[0], "apps/server/dist/bin.mjs");
        assert.deepEqual(run.args.slice(1, 6), [
          "auth",
          "pairing",
          "create",
          "--base-dir",
          harness.home,
        ]);
        assert.deepEqual(run.args.slice(run.args.indexOf("--ttl"), run.args.indexOf("--ttl") + 2), [
          "--ttl",
          "5m",
        ]);
        assert.deepEqual(
          run.args.filter((_, index) => run.args[index - 1] === "--scope"),
          [...AuthAdministrativeClientScopes],
        );
        assert.deepInclude(run.env as object, { ELECTRON_RUN_AS_NODE: "1" });
      }),
    ),
  );

  it.effect("uses the running server's own runtime when it is installed", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const versionDir = `${harness.home}/runtime/versions/1.2.3`;
        yield* fs.makeDirectory(versionDir, { recursive: true });
        yield* fs.writeFileString(`${versionDir}/t3`, "");
        yield* harness.serve({ port: 3793 });
        yield* harness.attach.hook.beforeStart;
        const run = pairingRuns(harness)[0]!;
        assert.equal(run.command, `${versionDir}/t3`);
        assert.equal(run.args[0], "auth");
        assert.notProperty(run.env as object, "ELECTRON_RUN_AS_NODE");
      }),
    ),
  );

  it.effect.each([
    ["another environment answers on its port", { environmentId: "env-someone-else" }, "different"],
    ["it speaks another protocol", { protocol: ORCHESTRATION_PROTOCOL_VERSION + 1 }, "protocol"],
    ["it does not answer on loopback", { answers: false }, "did not answer"],
  ] as const)("quits with the reason, and gets no credential, when %s", ([, server, reason]) =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793, ...server });
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "quit");
        assert.include(harness.errorBoxes[0], reason);
        assert.deepEqual(harness.events, ["quit"]);
        assert.deepEqual(harness.cli.runs, []);
        assert.deepEqual(harness.ownEvents, []);
        assertOnlyIpv4Loopback(harness);
      }),
    ),
  );

  // Another local account can hold any address the server does not, and the id is public.
  const elsewhere = [
    ["only [::1] answers", { answersOn: "[::1]" }],
    ["only localhost answers", { answersOn: "localhost" }],
    ["the server records [::1] as its address", { origin: "http://[::1]:3793" }],
    ["the server records localhost as its address", { origin: "http://localhost:3793" }],
    ["the server records a network address", { origin: "http://100.64.0.1:3793" }],
  ] as const;

  it.effect.each(elsewhere)(
    "makes and sends no credential when %s, for the service",
    ([, server]) =>
      withHarness({}, (harness) =>
        Effect.gen(function* () {
          yield* harness.serve({ port: 3793, ...server });
          assert.equal(yield* drive(harness.attach.hook.beforeStart), "quit");
          assert.include(harness.errorBoxes[0], "127.0.0.1");
          assert.deepEqual(harness.cli.runs, []);
          assert.isTrue(Option.isNone(yield* harness.attach.primary.currentConfig));
          assert.isTrue(harness.requests.every((request) => !request.authorization));
          assertOnlyIpv4Loopback(harness);
        }),
      ),
  );

  it.effect.each(elsewhere)(
    "offers no connection and makes no credential when %s, for another server",
    ([, server]) =>
      withHarness({ answers: [0] }, (harness) =>
        Effect.gen(function* () {
          yield* harness.serve({ port: 3793, serviceManaged: false, ...server });
          assert.isUndefined(yield* drive(harness.attach.hook.beforeStart));
          assert.deepEqual(harness.boxes, []);
          assert.deepEqual(harness.cli.runs, []);
          assertOnlyIpv4Loopback(harness);
        }),
      ),
  );

  it.effect("quits with the reason when the credential cannot be made", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        harness.cli.exitCode = 1;
        yield* harness.serve({ port: 3793 });
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "quit");
        assert.include(harness.errorBoxes[0], "the command said why");
        assert.deepEqual(harness.ownEvents, []);
      }),
    ),
  );

  it.effect("waits minutes for a starting service to say where it listens", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        // Starting: the home is held while the database opens.
        yield* harness.serve({ port: 3793, record: false, answers: false });
        yield* Effect.sleep("2 minutes").pipe(
          Effect.andThen(harness.serve({ port: 3793 })),
          Effect.forkChild,
        );
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "attached");
        assert.deepEqual(harness.errorBoxes, []);
        assert.deepEqual(harness.ownEvents, []);
      }),
    ),
  );

  it.effect("stops waiting when the home's holder never says where it listens", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793, record: false, answers: false });
        assert.isUndefined(yield* drive(harness.attach.hook.beforeStart));
        const waited = yield* Clock.currentTimeMillis;
        assert.isAtLeast(waited, Duration.toMillis("3 minutes"));
        assert.isBelow(waited, Duration.toMillis("4 minutes"));
        assert.deepEqual(harness.cli.runs, []);
      }),
    ),
  );

  it.effect("starts again, to attach, when a service took the home from the app's server", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        assert.isUndefined(yield* harness.attach.hook.beforeStart);
        // It came up while the app's own server was starting, which then found the home owned.
        yield* harness.serve({ port: 3793, record: false, answers: false });
        assert.isTrue(yield* drive(relaunchOnce(harness)));
        assert.deepEqual(harness.events, ["relaunch --flag", "quit"]);
        assert.deepEqual(harness.errorBoxes, []);
      }),
    ),
  );

  it.effect.each([
    ["no server holds the home", {}, false],
    ["the app runs only in WSL", { wslOnly: true, wslBackendEnabled: true }, true],
  ] as const)("does not start again when %s", ([, settings, held]) =>
    withHarness({ settings }, (harness) =>
      Effect.gen(function* () {
        if (held) yield* harness.serve({ port: 3793 });
        assert.isFalse(yield* drive(relaunchOnce(harness)));
        assert.deepEqual(harness.events, []);
      }),
    ),
  );

  it.effect("leaves startup alone when no server holds the home", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        assert.isUndefined(yield* harness.attach.hook.beforeStart);
        const { primary } = harness.attach;
        yield* primary.start;
        yield* primary.stop();
        assert.deepEqual(harness.ownEvents, ["start", "stop"]);
        assert.isTrue(Option.isNone(yield* primary.currentConfig));
        assert.deepEqual(harness.cli.runs, []);
      }),
    ),
  );

  it.effect("leaves a WSL-only app alone", () =>
    withHarness({ settings: { wslOnly: true, wslBackendEnabled: true } }, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793 });
        assert.isUndefined(yield* harness.attach.hook.beforeStart);
        assert.deepEqual(harness.cli.runs, []);
      }),
    ),
  );
});

describe("a server the app did not start that is not the service", () => {
  const foreground = { port: 3800, serviceManaged: false } as const;

  it.effect("offers Connect to it, and attaches when chosen", () =>
    withHarness({ answers: [0] }, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve(foreground);
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "attached");
        assert.deepEqual(harness.boxes[0]!.buttons, ["Connect to it", "Quit"]);
        // Today's message stays.
        assert.include(harness.boxes[0]!.detail, "PID");
        assert.include(harness.boxes[0]!.detail, "3800");
        yield* drive(harness.attach.primary.start);
        assert.deepEqual(harness.ownEvents, []);
      }),
    ),
  );

  it.effect("quits when the person chooses Quit", () =>
    withHarness({ answers: [1] }, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve(foreground);
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "quit");
        assert.deepEqual(harness.events, ["quit"]);
        assert.deepEqual(harness.cli.runs, []);
      }),
    ),
  );

  it.effect.each([
    ["it does not answer on loopback", { ...foreground, answers: false }, [] as const],
    ["the dialog cannot be shown", foreground, ["fail"] as const],
  ] as const)("leaves upstream's error box to explain when %s", ([, server, answers]) =>
    withHarness({ answers }, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve(server);
        assert.isUndefined(yield* drive(harness.attach.hook.beforeStart));
        assert.deepEqual(harness.cli.runs, []);
      }),
    ),
  );

  it.effect("starts its own server when the home frees within the grace", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve(foreground);
        const decision = yield* Effect.forkChild(harness.attach.hook.beforeStart);
        yield* settle;
        harness.stopServer();
        assert.isUndefined(yield* drive(Fiber.join(decision)));
        assert.deepEqual(harness.boxes, []);
      }),
    ),
  );
});

describe("while attached, when the service stops", () => {
  const stopAndAwaitOffer = (harness: Harness) =>
    Effect.gen(function* () {
      harness.stopServer();
      yield* pollTimes(1);
      assert.include(harness.events, "not-ready");
      assert.isFalse((yield* harness.attach.primary.snapshot).ready);
      // Not at once: a restart takes a few seconds.
      yield* pollTimes(7);
      assert.deepEqual(harness.boxes, []);
      yield* pollTimes(1);
      yield* until(() => harness.boxes.length === 1);
      yield* settle;
    });

  it.effect("shows the two choices, once while the box is open", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        yield* stopAndAwaitOffer(harness);
        assert.equal(harness.boxes[0]!.message, "The background service stopped");
        assert.deepEqual(harness.boxes[0]!.buttons, [
          "Start the service",
          "Run a server in the app",
          "Keep waiting",
        ]);
        // Past the time it would ask again.
        yield* pollTimes(400);
        assert.equal(harness.boxes.length, 1);
        // It never starts anything by itself.
        assert.equal(startRuns(harness).length, 0);
        assert.deepEqual(harness.ownEvents, []);
      }),
    ),
  );

  it.effect("Start the service runs `service start` for this home", () =>
    withHarness({ answers: [0] }, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        yield* stopAndAwaitOffer(harness);
        yield* until(() => startRuns(harness).length === 1);
        assert.deepEqual(startRuns(harness)[0]!.args.slice(1), [
          "service",
          "start",
          "--base-dir",
          harness.home,
        ]);
        assert.deepEqual(harness.ownEvents, []);
        assert.notInclude(harness.events, "quit");
      }),
    ),
  );

  it.effect("says why when the service cannot be started", () =>
    withHarness({ answers: [0] }, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.cli.exitCode = 1;
        yield* stopAndAwaitOffer(harness);
        yield* until(() => harness.errorBoxes.length === 1);
        assert.include(harness.errorBoxes[0], "the command said why");
      }),
    ),
  );

  it.effect(
    "Run a server in the app relaunches, without the app link, while the home is free",
    () =>
      withHarness({ answers: [1] }, (harness) =>
        Effect.gen(function* () {
          yield* attachedToService(harness);
          yield* stopAndAwaitOffer(harness);
          yield* until(() => harness.events.includes("quit"));
          assert.include(harness.events, "relaunch --flag");
          assert.deepEqual(harness.ownEvents, []);
        }),
      ),
  );

  it.effect.each([
    ["Start the service", 0],
    ["Run a server in the app", 1],
  ] as const)("%s starts nothing when a server holds the home again at the click", ([, response]) =>
    withHarness({ answers: ["later"] }, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        yield* stopAndAwaitOffer(harness);
        // The service came back while the box was open.
        yield* harness.serve({ port: 3793 });
        harness.click(response);
        yield* settle;
        assert.equal(startRuns(harness).length, 0);
        assert.isFalse(harness.events.some((event) => event.startsWith("relaunch")));
        assert.notInclude(harness.events, "quit");
        assert.deepEqual(harness.ownEvents, []);
        yield* pollTimes(1);
        assert.isTrue((yield* harness.attach.primary.snapshot).ready);
      }),
    ),
  );

  it.effect("Run a server in the app starts nothing while another server only holds the lock", () =>
    withHarness({ answers: ["later"] }, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        yield* stopAndAwaitOffer(harness);
        yield* harness.serve({ port: 3793, record: false, answers: false });
        harness.click(1);
        yield* settle;
        assert.isFalse(harness.events.some((event) => event.startsWith("relaunch")));
      }),
    ),
  );

  it.effect("the watch that start begins notices the stop without being asked", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        for (let step = 0; step < 100 && harness.boxes.length === 0; step++) {
          yield* TestClock.adjust("1 second");
          yield* settle;
        }
        assert.equal(harness.boxes.length, 1);
        assert.include(harness.events, "not-ready");
      }),
    ),
  );

  it.effect("offers the choices within 10 s of the home becoming free", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        const seconds = yield* secondsUntilBox(harness, 30);
        assert.isAtMost(seconds, 10);
        // Not so soon that a restart would be offered the choices.
        assert.isAtLeast(seconds, 8);
      }),
    ),
  );

  it.effect("counts from when a slow stop lets go of the home, not from when it stopped", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        // Shutting down: the record is gone, nothing answers, and the lock is still held.
        yield* harness.serve({ port: 3793, record: false, answers: false });
        assert.equal(yield* secondsUntilBox(harness, 60), 60);
        harness.stopServer();
        const seconds = yield* secondsUntilBox(harness, 30);
        assert.isAtMost(seconds, 10);
        assert.isAtLeast(seconds, 8);
      }),
    ),
  );

  it.effect("offers nothing when a restart takes the home again after a few seconds", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        assert.equal(yield* secondsUntilBox(harness, 7), 7);
        yield* harness.serve({ port: 3793, record: false, answers: false });
        assert.equal(yield* secondsUntilBox(harness, 60), 60);
        assert.deepEqual(harness.boxes, []);
        yield* harness.serve({ port: 3793 });
        yield* TestClock.adjust("2 seconds");
        yield* settle;
        assert.isTrue((yield* harness.attach.primary.snapshot).ready);
      }),
    ),
  );

  it.effect("closes the box when the server comes back, and asks again after a new stop", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        yield* stopAndAwaitOffer(harness);
        assert.deepEqual(harness.closedBoxes, []);
        yield* harness.serve({ port: 3793 });
        yield* pollTimes(1);
        assert.deepEqual(harness.closedBoxes, ["The background service stopped"]);
        assert.isTrue((yield* harness.attach.primary.snapshot).ready);
        assert.equal(startRuns(harness).length, 0);
        assert.notInclude(harness.events, "quit");
        // The closed box's answer was not "Keep waiting": the next stop is offered as soon.
        harness.stopServer();
        yield* pollTimes(9);
        yield* until(() => harness.boxes.length === 2);
      }),
    ),
  );

  it.effect("reconnects by itself, with a new credential, when the service is back", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        yield* pollTimes(2);
        // Restarting: the home is held before anything answers.
        yield* harness.serve({ port: 3801, record: false, answers: false });
        yield* pollTimes(20);
        assert.deepEqual(harness.boxes, [], "no choices while a server holds the home");
        assert.isFalse((yield* harness.attach.primary.snapshot).ready);

        yield* harness.serve({ port: 3801 });
        yield* pollTimes(1);
        assert.isTrue((yield* harness.attach.primary.snapshot).ready);
        const config = Option.getOrThrow(yield* harness.attach.primary.currentConfig);
        assert.equal(config.httpBaseUrl.href, "http://127.0.0.1:3801/");
        assert.equal(config.bootstrap.desktopBootstrapToken, `${CREDENTIAL}-2`);
        assert.include(harness.events, "reload");
        assert.deepEqual(harness.ownEvents, []);
      }),
    ),
  );

  it.effect("stays disconnected, and makes no credential, when only [::1] answers", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        harness.stopServer();
        yield* pollTimes(1);
        yield* harness.serve({ port: 3793, answersOn: "[::1]" });
        yield* pollTimes(3);
        assert.isFalse((yield* harness.attach.primary.snapshot).ready);
        assert.equal(pairingRuns(harness).length, 1);
        assertOnlyIpv4Loopback(harness);
      }),
    ),
  );

  it.effect.each([
    ["keeps its sign-in, with no new credential, while the server still accepts it", true, 1, 0],
    ["keeps its sign-in after a temporary session check failure", true, 1, 1],
    ["makes a new credential when the server no longer knows the sign-in", false, 2, 0],
  ] as const)("on reconnect, %s", ([, accepted, credentials, unavailableSessionChecks]) =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* attachedToService(harness);
        const signIn = harness.attach.hook.signIn(
          { getBearerToken: Effect.succeed("signed-in") },
          Effect.succeed("signed-in"),
        );
        yield* signIn.getBearerToken;
        if (accepted) harness.signIns.sessions.add("signed-in");
        harness.stopServer();
        yield* pollTimes(1);
        yield* harness.serve({ port: 3801 });
        harness.signIns.unavailableSessionChecks = unavailableSessionChecks;
        yield* pollTimes(unavailableSessionChecks + 1);
        assert.isTrue((yield* harness.attach.primary.snapshot).ready);
        assert.equal(pairingRuns(harness).length, credentials);
        assert.deepEqual(
          harness.requests.filter((request) => request.authorization !== undefined),
          Array.from({ length: unavailableSessionChecks + 1 }, () => ({
            url: "http://127.0.0.1:3801/api/auth/session",
            authorization: "Bearer signed-in",
          })),
        );
      }),
    ),
  );
});

describe("signing in to a server the app did not start", () => {
  it.effect("reuses the same device session across app restarts until it is revoked", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        const signIn = signingInToService(harness, (auth) => drive(auth.getBearerToken));
        const first = yield* signIn;
        assert.equal(yield* signIn, first);
        assert.deepEqual(harness.signIns.exchanged, [`${CREDENTIAL}-1`]);
        assert.equal(pairingRuns(harness).length, 1);
        const fs = yield* FileSystem.FileSystem;
        const sessionFile = yield* fs.stat(`${harness.home}/userdata/desktop-attach-session`);
        assert.equal(sessionFile.mode & 0o777, 0o600);

        harness.signIns.sessions.delete(first);
        const replacement = yield* signIn;
        assert.notEqual(replacement, first);
        assert.equal(yield* signIn, replacement);
        assert.deepEqual(harness.signIns.exchanged, [`${CREDENTIAL}-1`, `${CREDENTIAL}-2`]);
        assert.equal(pairingRuns(harness).length, 2);
      }),
    ),
  );

  it.effect("never presents the saved session to a different home identity", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* signingInToService(harness, (auth) => drive(auth.getBearerToken));
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${harness.home}/userdata/environment-id`, "new-environment\n");
        yield* harness.serve({ port: 3793, environmentId: "new-environment" });
        assert.equal(yield* drive(harness.attach.hook.beforeStart), "attached");
        assert.equal(pairingRuns(harness).length, 2);
        assert.isFalse(harness.requests.some((request) => request.authorization !== undefined));
      }),
    ),
  );

  it.effect("gets a new credential when the reply to the first sign-in was lost", () =>
    withHarness({}, (harness) =>
      signingInToService(harness, (auth) =>
        Effect.gen(function* () {
          // An earlier sign-in that never connected, and one that did: neither is the lost one.
          const others = [
            listedSession("earlier", -60_000),
            listedSession("in-use", 60_000, "2026-12-01T00:00:00.000Z"),
          ];
          harness.signIns.listed.push(...others);
          harness.signIns.lostReplies = 1;
          const token = yield* drive(auth.getBearerToken);
          assert.equal(token, `access-${CREDENTIAL}-2`);
          // The lost reply, upstream's retry that the spent credential fails, then the new one.
          assert.deepEqual(harness.signIns.exchanged, [
            `${CREDENTIAL}-1`,
            `${CREDENTIAL}-1`,
            `${CREDENTIAL}-2`,
          ]);
          assert.equal(yield* auth.getBearerToken, token);
          assert.equal(pairingRuns(harness).length, 2);
          // The session the lost reply carried is revoked; the one in use stays.
          yield* settle;
          assert.deepEqual(
            harness.signIns.listed.map((session) => session.sessionId),
            ["earlier", "in-use", token],
          );
        }),
      ),
    ),
  );

  it.effect("tries one new credential each time, so a later call can still sign in", () =>
    withHarness({}, (harness) =>
      signingInToService(harness, (auth) =>
        Effect.gen(function* () {
          harness.signIns.rejectAll = true;
          const error = yield* drive(Effect.flip(auth.getBearerToken));
          assert.equal(error._tag, "DesktopLocalEnvironmentAuthSessionBootstrapError");
          assert.deepEqual(harness.signIns.exchanged, [`${CREDENTIAL}-1`, `${CREDENTIAL}-2`]);
          assert.equal(pairingRuns(harness).length, 2);

          harness.signIns.rejectAll = false;
          assert.equal(yield* drive(auth.getBearerToken), `access-${CREDENTIAL}-2`);
        }),
      ),
    ),
  );

  it.effect("makes no new credential when only [::1] answers by then", () =>
    withHarness({}, (harness) =>
      signingInToService(harness, (auth) =>
        Effect.gen(function* () {
          harness.stopServer();
          yield* harness.serve({ port: 3793, answersOn: "[::1]" });
          harness.signIns.rejectAll = true;
          yield* drive(Effect.flip(auth.getBearerToken));
          assert.equal(pairingRuns(harness).length, 1);
          assertOnlyIpv4Loopback(harness);
        }),
      ),
    ),
  );
});

describe("the pool main.ts builds", () => {
  it.effect("delivers the startup hook and the attaching primary through layer composition", () =>
    withHarness({}, (harness) =>
      Effect.gen(function* () {
        yield* harness.serve({ port: 3793 });
        yield* Effect.gen(function* () {
          assert.equal(yield* ServiceAttach.beforeStart, "attached");
          const pool = yield* DesktopBackendPool.DesktopBackendPool;
          const primary = yield* pool.primary;
          const listed = (yield* pool.list)[0]!;
          const found = Option.getOrThrow(
            yield* pool.get(DesktopBackendManager.PRIMARY_INSTANCE_ID),
          );
          for (const instance of [primary, listed, found]) {
            assert.equal(
              Option.getOrThrow(yield* instance.currentConfig).httpBaseUrl.href,
              "http://127.0.0.1:3793/",
            );
          }
        }).pipe(Effect.provide(composedApp(harness)));
      }),
    ),
  );
});

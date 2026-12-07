// Another machine for the regression suite: a second server on its own home with its own label,
// so the sidebar and the picker can tell the two machines apart (the upstream scenario helper
// gives both servers the same label).
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { APP_DIR } from "../../e2e.config.ts";
import { ScenarioError } from "../../scenarios/shell.ts";
import { prepareHome, SCENARIO_MACHINE_ENV, start } from "../../scenarios/start-app.ts";
import { HUB_HOME } from "./hub.ts";

export interface Machine {
  readonly home: string;
  readonly label: string;
  /** The server's address and a pairing code for Settings > Connections > Add environment. */
  readonly ready: Promise<{ readonly host: string; readonly token: string }>;
  readonly stop: () => Promise<unknown>;
}

const SettingsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSettings = Schema.decodeUnknownEffect(SettingsJson);
const encodeSettings = Schema.encodeEffect(SettingsJson);

const run = Effect.fn("regression.machine")(function* (
  home: string,
  label: string,
  settings: Readonly<Record<string, unknown>>,
  devUrl: string,
  env: NodeJS.ProcessEnv,
  paired: (target: { readonly host: string; readonly token: string }) => void,
) {
  const path = yield* Path.Path;
  const node = yield* HostProcess.ExecutablePath;
  const hostEnvironment = yield* HostProcess.Environment;
  const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
  yield* prepareHome(home);
  const fs = yield* FileSystem.FileSystem;
  const settingsFile = path.join(home, "userdata/settings.json");
  const current = yield* decodeSettings(yield* fs.readFileString(settingsFile));
  yield* fs.writeFileString(settingsFile, yield* encodeSettings({ ...current, ...settings }));
  const credential = (yield* SecureRandom.SecureRandom.use((random) => random.uuidV4()).pipe(
    Effect.provide(NodeCrypto.layer),
  )).replaceAll("-", "");
  yield* fs.writeFileString(path.join(home, "browser-dev-token"), credential, { mode: 0o600 });
  const token = yield* Deferred.make<string>();
  const server = yield* start({
    cwd: APP_DIR,
    command: node,
    args: [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      home,
      "--dev-url",
      devUrl,
    ],
    env: {
      PATH: `${path.join(home, "bin")}:${hostEnvironment.PATH ?? ""}`,
      HOME: hostEnvironment.HOME,
      T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
      ...SCENARIO_MACHINE_ENV,
      T3CODE_ENVIRONMENT_LABEL: label,
      T3CODE_MODE: "web",
      T3CODE_DEV_AUTH_TOKEN: credential,
      ...env,
    },
    onLine: (line) => {
      const value = /^Token:\s*(\S+)/.exec(line)?.[1];
      return value === undefined ? Effect.void : Deferred.succeed(token, value).pipe(Effect.asVoid);
    },
  });
  const exited = server.exitCode.pipe(
    Effect.flatMap(
      (code) => new ScenarioError({ message: `${label} exited with code ${code} at startup.` }),
    ),
  );
  paired({
    host: `http://127.0.0.1:${port}`,
    token: yield* Effect.raceFirst(Deferred.await(token), exited),
  });
  return yield* Effect.never;
});

/** Starts a machine called `label` for the web app at `devUrl`, with extra server settings. */
export function startMachine(
  devUrl: string,
  label: string,
  settings: Readonly<Record<string, unknown>> = {},
  env: NodeJS.ProcessEnv = {},
): Machine {
  const home = `${HUB_HOME}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const pairing = Promise.withResolvers<{ readonly host: string; readonly token: string }>();
  const server = Effect.runFork(
    run(home, label, settings, devUrl, env, pairing.resolve).pipe(
      Effect.scoped,
      Effect.provide([NodeServices.layer, NetService.layer]),
    ),
  );
  server.addObserver((exit) =>
    pairing.reject(
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : new Error(`${label} stopped.`),
    ),
  );
  // A test that never awaits `ready` must not fail on an unhandled rejection at stop.
  pairing.promise.catch(() => undefined);
  return {
    home,
    label,
    ready: pairing.promise,
    stop: () => Effect.runPromise(Fiber.interrupt(server)),
  };
}
